import { VellumError } from "../../errors.js";
import { lockOfficeParserPath, waitForOfficeWasmReady } from "../../worker/office-wasm-bridge.js";
import { formatOmmlToPlainText, type OoxmlChart, parseOmmlMath } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import { openOfficeArchive } from "../office-parse-limits.js";
import { tryParseDocxStreamWithWasm } from "../office-wasm-helpers.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { isFloating, orderAnchors } from "./docx-anchor.js";
import { noteBookmark, parseLinkedRuns } from "./docx-bookmarks.js";
import { applySectionHeadersFooters, readDocxHeaderFooterSet } from "./docx-header-footer.js";
import { parseRunContent } from "./docx-inline.js";
import { labelDocxNotes } from "./docx-note-labels.js";
import {
  createDocxNumberingState,
  type DocxNumberingMap,
  type DocxNumberingState,
  parseNumbering,
  resolveDocxListMarker,
} from "./docx-numbering.js";
import { headerBlockReader } from "./docx-page/header/read-blocks.js";
import { stampParagraphMedia } from "./docx-page/paragraph-media.js";
import { markBidiOverrideRuns, readBidiOverride } from "./docx-para/bidi-override.js";
import { applyDocxFinalParagraphView } from "./docx-para/hidden-marks.js";
import { parseWithLinkTooltip } from "./docx-para/link-tooltip.js";
import { numberingPictureBullets } from "./docx-para/numbering-pictures.js";
import { isSuppressedParagraphMark } from "./docx-para/paragraph-mark.js";
import { buildParagraphMeta } from "./docx-para/paragraph-meta.js";
import { stripPreviousFormatting } from "./docx-para/property-revisions.js";
import { LEGACY_AUTO_SPACE_PT, paragraphAutoSpace } from "./docx-para/relative-spacing.js";
import { readDefaultTabStop } from "./docx-position-tabs.js";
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
import { mergeRunCharStyle } from "./docx-style-props.js";
import { parseStylesWithDefaults } from "./docx-styles.js";
import { contrastPage } from "./docx-table/auto-contrast.js";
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
  matchTagBlocks,
  parseComments,
  parseRelationships,
  parseRunStyle,
  parseSectPrElement,
  resolveToggle,
} from "./docx-xml.js";

interface ParseContext {
  pendingBookmarks?: string[];
  rels: Map<string, DocxRelationship>;
  styles: Map<string, DocxStyleDef>;
  tableStyles: Map<string, DocxTableStyleDef>;
  docDefaults: DocxStyleDef;
  defaultParagraphStyleId?: string;
  defaultTabStopPt: number;
  autoParagraphSpacePt: number;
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
    const override = readBidiOverride(node.attrs);
    if (override) style.directionOverride = override;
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
  parseLinkedRuns(markBidiOverrideRuns(cleanP), ctx, segments, parseSlice);
  // Parsing a leading page break may create an empty run segment before it.
  // It is not a paragraph and must not claim the list marker before the break.
  const contentSegments = segments.filter((seg) => seg.kind === "pageBreak" || seg.runs.length > 0);
  return { segments: contentSegments, preBreakExtras, postBreakExtras };
}

function parseParagraphBlocks(
  pXml: string,
  ctx: ParseContext,
  cellStyleOverride?: Partial<DocxStyleDef>,
  inCell = false,
) {
  const pPr = matchTagBlocks(pXml.split(/<w:(?:drawing|pict)\b/, 1)[0], "w:pPr")[0]?.body ?? "";
  const sectBlock = matchTagBlocks(pPr, "w:sectPr")[0];
  const sectPr = sectBlock ? parseSectPrElement(sectBlock.body) : undefined;
  const { meta, styleDef, hideListMarker } = buildParagraphMeta(pPr, ctx);
  const mergedStyle = cellStyleOverride ? { ...styleDef, ...cellStyleOverride } : styleDef;
  const { segments, preBreakExtras, postBreakExtras } = collectParagraphRuns(
    pXml,
    ctx,
    mergedStyle,
  );
  const hasExtras = preBreakExtras.length > 0 || postBreakExtras.length > 0;
  if (segments.length > 0 || hasExtras || !isSuppressedParagraphMark(pPr)) {
    const marker = resolveDocxListMarker(
      pPr,
      styleDef,
      ctx.numbering,
      ctx.listCounters,
      ctx.warnings,
    );
    if (marker && hideListMarker) meta.firstLineIndent = Math.max(0, meta.firstLineIndent);
    else meta.listMarker = marker;
  }
  // Drawings that float leave the line of their paragraph in place (#3722).
  const inFlow = [...preBreakExtras, ...postBreakExtras].some((block) => !isFloating(block));
  const blocks = buildParagraphBlocksFromSegments(segments, meta, inFlow);
  const i = blocks.findIndex((b) => b.kind === "pageBreak");
  const pre = stampParagraphMedia(preBreakExtras, meta, inCell);
  const post = stampParagraphMedia(postBreakExtras, meta, inCell);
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
  const cb = (pXml: string, o?: Partial<DocxStyleDef>) =>
    parseParagraphBlocks(pXml, ctx, o, true).blocks;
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
    numberingRelsXml,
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
      "word/_rels/numbering.xml.rels",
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
    ? parseStylesWithDefaults(applyDocxTheme(stripPreviousFormatting(stylesXml), themeXml))
    : { styles: new Map(), tableStyles: new Map(), docDefaults: { headingLevel: null } };
  const ctx: ParseContext = {
    rels,
    styles: ps.styles,
    tableStyles: ps.tableStyles,
    docDefaults: ps.docDefaults,
    defaultParagraphStyleId: ps.defaultParagraphStyleId,
    defaultTabStopPt: readDefaultTabStop(settingsXml),
    autoParagraphSpacePt: paragraphAutoSpace(settingsXml),
    numbering: numberingXml
      ? parseNumbering(
          numberingXml,
          ps.styles,
          numberingPictureBullets(numberingXml, numberingRelsXml, media),
        )
      : new Map(),
    listCounters: createDocxNumberingState(),
    runBudget: createDocxRunBudget({ warnings: sharedWarnings }),
    charts,
    warnings: sharedWarnings,
  };
  const selected = stripAlternateContentFallbacks(applyDocxTheme(docXml, themeXml));
  const rawBodyXml = matchTagBlocks(selected, "w:body")[0]?.body ?? selected;
  const expandedBody = await expandDocxAltChunks(
    rawBodyXml,
    bytes,
    byName,
    rels,
    budget,
    ctx.warnings,
  );
  const finalParagraphView = (xml: string) =>
    applyDocxFinalParagraphView(stripPreviousFormatting(xml), ctx);
  const bodyXml = finalParagraphView(expandedBody);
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
  const readHeaderBlocks = headerBlockReader(
    firstPageSetup,
    (xml) => finalParagraphView(applyDocxTheme(xml, themeXml)),
    (partRels) => {
      const own = {
        ...ctx,
        rels: partRels,
        listCounters: createDocxNumberingState(),
        warnings: [],
      };
      return {
        paragraph: (pXml) => parseParagraphBlocks(pXml, own),
        table: (tblXml, countNested) => parseTable(tblXml, own, countNested),
      };
    },
  );
  await applySectionHeadersFooters(
    sections,
    bytes,
    byName,
    settingsXml,
    rels,
    budget,
    readHeaderBlocks,
  );
  const imagePaths = collectDocxImagePaths(blocks);
  const warnings = [...ctx.warnings, ...collectUnrenderableMediaWarnings(imagePaths, media)];
  const loadHf = (tag: "w:headerReference" | "w:footerReference") =>
    readDocxHeaderFooterSet(bytes, byName, bodyXml, settingsXml, rels, tag, budget);
  const firstSetup = sections[0]?.pageSetup;
  const [fallbackH, fallbackF] = await Promise.all([
    firstSetup?.headers ?? loadHf("w:headerReference"),
    firstSetup?.footers ?? loadHf("w:footerReference"),
  ]);
  const parts = buildOptionalDocxParts(footnotesXml, endnotesXml, warnings, finalParagraphView);
  labelDocxNotes(blocks, firstPageSetup, parts);
  const pageBackground = resolvePageBackground(docXml, settingsXml);
  contrastPage(blocks, pageBackground);
  return {
    title: fileName || "DOCX Document",
    addParagraphSpacing: ctx.autoParagraphSpacePt === LEGACY_AUTO_SPACE_PT,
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
