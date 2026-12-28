import { VellumError } from "../../errors.js";
import { lockOfficeParserPath, waitForOfficeWasmReady } from "../../worker/office-wasm-bridge.js";
import { formatOmmlToPlainText, type OoxmlChart, parseOmmlMath } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import { openOfficeArchive } from "../office-parse-limits.js";
import { tryParseDocxStreamWithWasm } from "../office-wasm-helpers.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { orderAnchors } from "./docx-anchor.js";
import { noteBookmark, parseLinkedRuns } from "./docx-bookmarks.js";
import { applySectionHeadersFooters, readDocxHeaderFooterSet } from "./docx-header-footer.js";
import { parseRunContent } from "./docx-inline.js";
import { labelDocxNotes } from "./docx-note-labels.js";
import {
  createDocxNumberingState,
  type DocxNumberingMap,
  type DocxNumberingState,
  parseNumbering,
  resolveDocxListIndent,
  resolveDocxListMarker,
  resolveDocxListSuffix,
} from "./docx-numbering.js";
import { readFirstLineIndent } from "./docx-para/indent.js";
import { parseWithLinkTooltip } from "./docx-para/link-tooltip.js";
import { isSuppressedParagraphMark, paragraphMarkFontSize } from "./docx-para/paragraph-mark.js";
import { rubyRunXml } from "./docx-ruby.js";
import { createDocxRunBudget, type DocxRunBudget } from "./docx-run-limits.js";
import {
  buildParagraphBlocksFromSegments,
  type ParagraphFieldFrame,
  type ParagraphSegment,
  parseSingleRunBody,
  stripAlternateContentFallbacks,
  stripHiddenRevisionBlocks,
} from "./docx-run-parser.js";
import {
  buildOptionalDocxParts,
  collectDocxImagePaths,
  expandDocxAltChunks,
  parseBodySections,
  readDocxMediaAndCharts,
  resolveDocxMainPartPath,
  resolvePageBackground,
} from "./docx-sections.js";
import {
  mergeRunCharStyle,
  type ParagraphMeta,
  parseParaFlowFlags,
  parseParagraphBoxProps,
} from "./docx-style-props.js";
import { parseStylesWithDefaults } from "./docx-styles.js";
import { applyDocxTheme } from "./docx-table/theme.js";
import { parseDocxTable } from "./docx-table-parser.js";
import type {
  DocxBlock,
  DocxParsedDocument,
  DocxRelationship,
  DocxRun,
  DocxStyleDef,
  DocxTable,
  DocxTableStyleDef,
} from "./docx-types.js";
import { DEFAULT_RUN_STYLE } from "./docx-types.js";
import {
  directHeadingLevel,
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseComments,
  parseRelationships,
  parseRunStyle,
  parseSectPrElement,
  parseTabStops,
  readTwipsAttr,
  resolveToggle,
} from "./docx-xml.js";

interface ParseContext {
  pendingBookmarks?: string[];
  rels: Map<string, DocxRelationship>;
  styles: Map<string, DocxStyleDef>;
  tableStyles: Map<string, DocxTableStyleDef>;
  docDefaults: DocxStyleDef;
  defaultParagraphStyleId?: string;
  numbering: DocxNumberingMap;
  listCounters: DocxNumberingState;
  runBudget: DocxRunBudget;
  charts: Map<string, OoxmlChart>;
  warnings: string[];
}

function parseRunItems(
  xml: string,
  ctx: ParseContext,
  styleDef: DocxStyleDef | undefined,
  hyperlink: string | undefined,
  segments: ParagraphSegment[],
  preBreakExtras: DocxBlock[],
  postBreakExtras: DocxBlock[],
  fieldState: ParagraphFieldFrame[],
): void {
  const getCurrentRuns = (): DocxRun[] => {
    const last = segments.at(-1);
    if (last && last.kind === "runs") return last.runs;
    const next: DocxRun[] = [];
    segments.push({ kind: "runs", runs: next });
    return next;
  };
  for (const node of matchBalancedTags(stripAlternateContentFallbacks(xml), [
    "w:r",
    "m:oMath",
    "w:ruby",
  ])) {
    if (node.tag === "m:oMath") {
      const text = formatOmmlToPlainText(parseOmmlMath(node.full)).trim();
      if (text && ctx.runBudget.tryConsumeRun()) {
        getCurrentRuns().push({ text, style: { ...DEFAULT_RUN_STYLE, italic: true } });
      }
      continue;
    }
    const runXml = rubyRunXml(node);
    const rPrXml = matchTagBlocks(runXml.split("<w:ruby", 1)[0] ?? "", "w:rPr")[0]?.body ?? "";
    const runDef = mergeRunCharStyle(rPrXml, ctx.styles, styleDef);
    if (resolveToggle(rPrXml, "w:vanish", Boolean(runDef?.vanish))) continue;
    if (!ctx.runBudget.canConsumeRun()) {
      ctx.runBudget.tryConsumeRun();
      break;
    }
    const style = parseRunStyle(rPrXml, runDef);
    const target = segments.some((s) => s.kind === "pageBreak") ? postBreakExtras : preBreakExtras;
    parseRunContent(runXml, ctx, target, style, hyperlink, getCurrentRuns, (xml) => {
      parseSingleRunBody(
        xml,
        style,
        hyperlink,
        getCurrentRuns,
        segments,
        fieldState,
        ctx.runBudget,
      );
    });
  }
}

function collectParagraphRuns(pXml: string, ctx: ParseContext, styleDef: DocxStyleDef | undefined) {
  const segments: ParagraphSegment[] = [];
  const preBreakExtras: DocxBlock[] = [];
  const postBreakExtras: DocxBlock[] = [];
  const fieldState: ParagraphFieldFrame[] = [];
  const cleanP = stripHiddenRevisionBlocks(stripAlternateContentFallbacks(pXml));
  const parseSlice = (slice: string, href?: string, tooltip?: string) =>
    parseWithLinkTooltip(segments, href, tooltip, () =>
      parseRunItems(
        slice,
        ctx,
        styleDef,
        href,
        segments,
        preBreakExtras,
        postBreakExtras,
        fieldState,
      ),
    );
  parseLinkedRuns(cleanP, ctx, segments, parseSlice);
  // Parsing a leading page break may create an empty run segment before it.
  // It is not a paragraph and must not claim the list marker before the break.
  const contentSegments = segments.filter((seg) => seg.kind === "pageBreak" || seg.runs.length > 0);
  return { segments: contentSegments, preBreakExtras, postBreakExtras };
}

function resolveParagraphStyle(pPr: string, ctx: ParseContext) {
  const pStyleBlock = matchTagBlocks(pPr, "w:pStyle")[0];
  const styleId = pStyleBlock ? getXmlAttr(pStyleBlock.header, "w:val") : null;
  const styleDef = styleId
    ? (ctx.styles.get(styleId) ?? ctx.docDefaults)
    : ((ctx.defaultParagraphStyleId ? ctx.styles.get(ctx.defaultParagraphStyleId) : undefined) ??
      ctx.docDefaults);
  return { styleId: styleId ?? ctx.defaultParagraphStyleId, styleDef };
}

function buildParagraphMeta(
  pPr: string,
  ctx: ParseContext,
): { meta: ParagraphMeta; styleDef: DocxStyleDef } {
  const { styleId, styleDef } = resolveParagraphStyle(pPr, ctx);
  const hMatch = styleId ? /heading(\d+)/i.exec(styleId) : null;
  const headingLevel =
    styleDef.headingLevel ?? (hMatch ? Number.parseInt(hMatch[1] ?? "1", 10) : null);
  const bidi = resolveToggle(pPr, "w:bidi");
  const jc = matchTagBlocks(pPr, "w:jc")[0];
  const tabs = parseTabStops(pPr, styleDef.tabs);
  const boxProps = parseParagraphBoxProps(pPr, styleDef);
  const indHeader = matchTagBlocks(pPr, "w:ind")[0]?.header ?? "";
  const hasExplicitLeft = /w:(?:left|start)\s*=/i.test(indHeader);
  const listIndent = resolveDocxListIndent(pPr, styleDef, ctx.numbering);
  return {
    styleDef,
    meta: {
      ...(styleId ? { styleId } : {}),
      headingLevel: directHeadingLevel(pPr, headingLevel),
      kinsoku: resolveToggle(pPr, "w:kinsoku", true),
      wordWrap: resolveToggle(pPr, "w:wordWrap", true),
      ...(bidi ? { bidi } : {}),
      align:
        parseAlign(jc ? getXmlAttr(jc.header, "w:val") : null, bidi) ??
        styleDef.align ??
        (bidi ? "right" : "left"),
      spaceBefore: readTwipsAttr(pPr, "w:spacing", "w:before", styleDef.spaceBefore ?? 0),
      spaceAfter: readTwipsAttr(pPr, "w:spacing", "w:after", styleDef.spaceAfter ?? 6),
      ...boxProps,
      indentLeft: hasExplicitLeft ? boxProps.indentLeft : (listIndent?.left ?? boxProps.indentLeft),
      ...parseParaFlowFlags(pPr, styleDef),
      firstLineIndent:
        readFirstLineIndent(indHeader) ?? listIndent?.firstLine ?? styleDef.firstLineIndent ?? 0,
      ...(tabs ? { tabs } : {}),
      defaultFontSize: paragraphMarkFontSize(
        pPr,
        styleDef.fontSize ?? ctx.docDefaults.fontSize ?? 11,
      ),
      listSuffix: resolveDocxListSuffix(pPr, styleDef, ctx.numbering),
    },
  };
}

function parseParagraphBlocks(
  pXml: string,
  ctx: ParseContext,
  cellStyleOverride?: Partial<DocxStyleDef>,
) {
  const pPr = matchTagBlocks(pXml.split(/<w:(?:drawing|pict)\b/, 1)[0], "w:pPr")[0]?.body ?? "";
  const sectBlock = matchTagBlocks(pPr, "w:sectPr")[0];
  const sectPr = sectBlock ? parseSectPrElement(sectBlock.body) : undefined;
  const { meta, styleDef } = buildParagraphMeta(pPr, ctx);
  const mergedStyle = cellStyleOverride ? { ...styleDef, ...cellStyleOverride } : styleDef;
  const { segments, preBreakExtras, postBreakExtras } = collectParagraphRuns(
    pXml,
    ctx,
    mergedStyle,
  );
  const hasExtras = preBreakExtras.length > 0 || postBreakExtras.length > 0;
  if (segments.length > 0 || hasExtras || !isSuppressedParagraphMark(pPr)) {
    meta.listMarker = resolveDocxListMarker(
      pPr,
      styleDef,
      ctx.numbering,
      ctx.listCounters,
      ctx.warnings,
    );
  }
  const blocks = buildParagraphBlocksFromSegments(segments, meta, hasExtras);
  const stampAlign = (arr: DocxBlock[]) =>
    arr.map((b) =>
      meta.align !== "left" && (b.kind === "chart" || (b.kind === "image" && !b.floating))
        ? { ...b, align: meta.align }
        : b,
    );
  const i = blocks.findIndex((b) => b.kind === "pageBreak");
  const pre = stampAlign(preBreakExtras);
  const post = stampAlign(postBreakExtras);
  const ordered =
    i === -1
      ? orderAnchors(blocks, [...pre, ...post])
      : [
          ...orderAnchors(blocks.slice(0, i), pre),
          blocks[i],
          ...orderAnchors(blocks.slice(i + 1), post),
        ];
  return {
    blocks: ordered,
    ...(sectPr ? { sectPr } : {}),
    ...(sectBlock ? { sectPrXml: sectBlock.body } : {}),
  };
}

function parseTable(tblXml: string, ctx: ParseContext, countNested: () => void): DocxTable {
  const cb = (pXml: string, o?: Partial<DocxStyleDef>) => parseParagraphBlocks(pXml, ctx, o).blocks;
  return parseDocxTable(tblXml, cb, ctx.tableStyles, countNested);
}

async function readOptionalText(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  name: string,
  budget: ZipReadBudget,
): Promise<string> {
  const entry = byName.get(name.toLowerCase());
  return entry ? readZipEntryText(bytes, entry, { budget }) : "";
}

export async function parseDocxArchive(
  bytes: Uint8Array,
  fileName: string,
  useFallbackLimits = false,
): Promise<DocxParsedDocument> {
  const { entries, budget } = openOfficeArchive(bytes, useFallbackLimits);
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
  const { docPath, relsPath } = await resolveDocxMainPartPath(bytes, byName, budget);
  const docXml =
    (await readOptionalText(bytes, byName, docPath, budget)) ||
    (docPath !== "word/document.xml"
      ? await readOptionalText(bytes, byName, "word/document.xml", budget)
      : "");
  if (!docXml)
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Missing ${docPath} inside DOCX archive.`);
  const [
    relsXml,
    stylesXml,
    numberingXml,
    commentsXml,
    footnotesXml,
    endnotesXml,
    settingsXml,
    themeXml,
  ] = await Promise.all(
    [
      relsPath,
      "word/styles.xml",
      "word/numbering.xml",
      "word/comments.xml",
      "word/footnotes.xml",
      "word/endnotes.xml",
      "word/settings.xml",
      "word/theme/theme1.xml",
    ].map((p) => readOptionalText(bytes, byName, p, budget)),
  );
  const sharedWarnings: string[] = [];
  const { media, charts } = await readDocxMediaAndCharts(entries, bytes, budget, sharedWarnings);
  const rels = relsXml ? parseRelationships(relsXml) : new Map<string, DocxRelationship>();
  const ps: ReturnType<typeof parseStylesWithDefaults> = stylesXml
    ? parseStylesWithDefaults(applyDocxTheme(stylesXml, themeXml))
    : { styles: new Map(), tableStyles: new Map(), docDefaults: { headingLevel: null } };
  const ctx: ParseContext = {
    rels,
    styles: ps.styles,
    tableStyles: ps.tableStyles,
    docDefaults: ps.docDefaults,
    defaultParagraphStyleId: ps.defaultParagraphStyleId,
    numbering: numberingXml ? parseNumbering(numberingXml) : new Map(),
    listCounters: createDocxNumberingState(),
    runBudget: createDocxRunBudget({ warnings: sharedWarnings }),
    charts,
    warnings: sharedWarnings,
  };
  const selected = stripAlternateContentFallbacks(applyDocxTheme(docXml, themeXml));
  const rawBodyXml = matchTagBlocks(selected, "w:body")[0]?.body ?? selected;
  const bodyXml = await expandDocxAltChunks(rawBodyXml, bytes, byName, rels, budget, ctx.warnings);
  const lastSect = matchTagBlocks(bodyXml, "w:sectPr").at(-1);
  const sectSetup = parseSectPrElement(lastSect?.body ?? "");
  const wasmReady = await waitForOfficeWasmReady();
  if (!wasmReady) lockOfficeParserPath("ts");
  const hasMultipleSections = matchTagBlocks(bodyXml, "w:sectPr").length > 1;
  const hasStyles = Boolean(stylesXml && /<w:style\b/i.test(stylesXml));
  const wasmBlocks = hasMultipleSections
    ? null
    : tryParseDocxStreamWithWasm(fileName, bodyXml, rels, hasStyles);
  const parserPath = wasmBlocks ? "wasm" : "ts";
  const parsedBody = wasmBlocks
    ? {
        blocks: wasmBlocks,
        firstPageSetup: sectSetup,
        sections: [{ pageSetup: sectSetup, blocks: wasmBlocks }],
      }
    : parseBodySections(
        bodyXml,
        sectSetup,
        (pXml) => parseParagraphBlocks(pXml, ctx),
        (tblXml, countNested) => parseTable(tblXml, ctx, countNested),
        lastSect?.body,
        (attrs) => noteBookmark(ctx, attrs),
      );
  const { blocks, firstPageSetup, sections } = parsedBody;
  await applySectionHeadersFooters(sections, bytes, byName, settingsXml, rels, budget);
  const imagePaths = collectDocxImagePaths(blocks);
  const warnings = [...ctx.warnings, ...collectUnrenderableMediaWarnings(imagePaths, media)];
  const loadHf = (tag: "w:headerReference" | "w:footerReference") =>
    readDocxHeaderFooterSet(bytes, byName, bodyXml, settingsXml, rels, tag, budget);
  const firstSetup = sections[0]?.pageSetup;
  const [fallbackH, fallbackF] = await Promise.all([
    firstSetup?.headers ?? loadHf("w:headerReference"),
    firstSetup?.footers ?? loadHf("w:footerReference"),
  ]);
  const parts = buildOptionalDocxParts(footnotesXml, endnotesXml, warnings);
  labelDocxNotes(blocks, firstPageSetup, parts);
  const pageBackground = resolvePageBackground(docXml, settingsXml);
  return {
    title: fileName || "DOCX Document",
    pageSetup: firstPageSetup,
    ...(pageBackground ? { pageBackground } : {}),
    blocks,
    headerText: fallbackH.defaultText,
    footerText: fallbackF.defaultText,
    headers: fallbackH,
    footers: fallbackF,
    media,
    comments: commentsXml ? parseComments(commentsXml) : [],
    parserPath,
    ...parts,
  };
}
