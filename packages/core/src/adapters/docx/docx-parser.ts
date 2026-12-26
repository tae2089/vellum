import { VellumError } from "../../errors.js";
import { formatOmmlToPlainText, type OoxmlChart, parseOmmlMath } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import { tryParseDocxStreamWithWasm } from "../office-wasm-helpers.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { applySectionHeadersFooters, readDocxHeaderFooterSet } from "./docx-header-footer.js";
import {
  extractChartFromRun,
  extractImageFromRun,
  extractShapeFromRun,
  parseFootnotesXml,
} from "./docx-notes.js";
import {
  type DocxNumberingMap,
  parseNumbering,
  resolveDocxListIndent,
  resolveDocxListMarker,
} from "./docx-numbering.js";
import {
  type ParagraphSegment,
  parseSingleRunBody,
  stripAlternateContentFallbacks,
  stripBalancedXmlTags,
  stripHiddenRevisionBlocks,
} from "./docx-run-parser.js";
import {
  parseBodySections,
  readDocxMediaAndCharts,
  resolveDocxMainPartPath,
} from "./docx-sections.js";
import {
  createParagraphFromMeta,
  mergeRunCharStyle,
  type ParagraphMeta,
  parseParaFlowFlags,
  parseParagraphBoxProps,
} from "./docx-style-props.js";
import { parseStylesWithDefaults } from "./docx-styles.js";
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
  rels: Map<string, DocxRelationship>;
  styles: Map<string, DocxStyleDef>;
  tableStyles: Map<string, DocxTableStyleDef>;
  docDefaults: DocxStyleDef;
  defaultParagraphStyleId?: string;
  numbering: DocxNumberingMap;
  listCounters: Map<string, number>;
  charts: Map<string, OoxmlChart>;
  warnings: string[];
}

function pushRunMediaAndShape(body: string, ctx: ParseContext, target: DocxBlock[]): boolean {
  const img = extractImageFromRun(body, ctx.rels);
  if (img) target.push(img);
  const chart = extractChartFromRun(body, ctx.rels, ctx.charts);
  if (chart) target.push(chart);
  const shape = extractShapeFromRun(body);
  if (shape) target.push(shape);
  return Boolean(shape);
}

function parseRunItems(
  xml: string,
  ctx: ParseContext,
  styleDef: DocxStyleDef | undefined,
  hyperlink: string | undefined,
  segments: ParagraphSegment[],
  preBreakExtras: DocxBlock[],
  postBreakExtras: DocxBlock[],
): void {
  const getCurrentRuns = (): DocxRun[] => {
    const last = segments.at(-1);
    if (last && last.kind === "runs") return last.runs;
    const next: DocxRun[] = [];
    segments.push({ kind: "runs", runs: next });
    return next;
  };
  for (const node of matchBalancedTags(stripAlternateContentFallbacks(xml), ["w:r", "m:oMath"])) {
    if (node.tag === "m:oMath") {
      const text = formatOmmlToPlainText(parseOmmlMath(node.full)).trim();
      if (text) getCurrentRuns().push({ text, style: { ...DEFAULT_RUN_STYLE, italic: true } });
      continue;
    }
    const rPrXml = matchTagBlocks(node.body, "w:rPr")[0]?.body ?? "";
    if (resolveToggle(rPrXml, "w:vanish")) continue;
    const style = parseRunStyle(rPrXml, mergeRunCharStyle(rPrXml, ctx.styles, styleDef));
    const target = segments.some((s) => s.kind === "pageBreak") ? postBreakExtras : preBreakExtras;
    const hasShape = pushRunMediaAndShape(node.body, ctx, target);
    const runBodyForText = hasShape
      ? stripBalancedXmlTags(node.body, matchBalancedTags(node.body, ["w:drawing", "w:pict"]))
      : node.body;
    parseSingleRunBody(runBodyForText, style, hyperlink, getCurrentRuns, segments);
  }
}

function collectParagraphRuns(pXml: string, ctx: ParseContext, styleDef: DocxStyleDef | undefined) {
  const segments: ParagraphSegment[] = [];
  const preBreakExtras: DocxBlock[] = [];
  const postBreakExtras: DocxBlock[] = [];
  const cleanP = stripHiddenRevisionBlocks(stripAlternateContentFallbacks(pXml));
  const parseSlice = (slice: string, href?: string) =>
    parseRunItems(slice, ctx, styleDef, href, segments, preBreakExtras, postBreakExtras);
  let cursor = 0;
  for (const link of matchTagBlocks(cleanP, "w:hyperlink")) {
    if (link.start > cursor) parseSlice(cleanP.slice(cursor, link.start));
    const rId = getXmlAttr(link.header, "r:id");
    parseSlice(link.body, rId ? ctx.rels.get(rId)?.target : undefined);
    cursor = link.end;
  }
  if (cursor < cleanP.length) parseSlice(cleanP.slice(cursor));
  return { segments, preBreakExtras, postBreakExtras };
}

function buildParagraphBlocksFromSegments(
  segments: ParagraphSegment[],
  meta: ParagraphMeta,
  hasExtras: boolean,
): DocxBlock[] {
  const results: DocxBlock[] = [];
  let isFirstPara = true;
  for (const seg of segments) {
    if (seg.kind === "pageBreak") {
      results.push({ kind: "pageBreak" });
      continue;
    }
    if (seg.runs.length === 0 && !(isFirstPara && meta.listMarker)) continue;
    results.push(createParagraphFromMeta(seg.runs, meta, isFirstPara));
    isFirstPara = false;
  }
  if (isFirstPara && !hasExtras && results.length === 0) {
    results.push(createParagraphFromMeta([], meta, true));
  } else if (isFirstPara && meta.listMarker) {
    results.push(createParagraphFromMeta([], meta, true));
  }
  return results;
}

function resolveParagraphStyle(pPr: string, ctx: ParseContext) {
  const pStyleBlock = matchTagBlocks(pPr, "w:pStyle")[0];
  const styleId = pStyleBlock ? getXmlAttr(pStyleBlock.header, "w:val") : null;
  const styleDef = styleId
    ? (ctx.styles.get(styleId) ?? ctx.docDefaults)
    : ((ctx.defaultParagraphStyleId ? ctx.styles.get(ctx.defaultParagraphStyleId) : undefined) ??
      ctx.docDefaults);
  return { styleId, styleDef };
}

function resolveFirstLineIndent(pPr: string, styleDef: DocxStyleDef): number {
  const firstLinePt = readTwipsAttr(pPr, "w:ind", "w:firstLine", Number.NaN);
  if (Number.isFinite(firstLinePt)) return firstLinePt;
  const hangingPt = readTwipsAttr(pPr, "w:ind", "w:hanging", Number.NaN);
  return Number.isFinite(hangingPt) ? -hangingPt : (styleDef.firstLineIndent ?? 0);
}

function buildParagraphMeta(
  pPr: string,
  ctx: ParseContext,
): { meta: ParagraphMeta; styleDef: DocxStyleDef } {
  const { styleId, styleDef } = resolveParagraphStyle(pPr, ctx);
  const hMatch = styleId ? /heading(\d+)/i.exec(styleId) : null;
  const headingLevel =
    styleDef.headingLevel ?? (hMatch ? Number.parseInt(hMatch[1] ?? "1", 10) : null);
  const jc = matchTagBlocks(pPr, "w:jc")[0];
  const tabs = parseTabStops(pPr);
  const boxProps = parseParagraphBoxProps(pPr, styleDef);
  const hasExplicitLeft = /w:(?:left|start)\s*=/i.test(
    matchTagBlocks(pPr, "w:ind")[0]?.header ?? "",
  );
  const listIndent = !hasExplicitLeft
    ? resolveDocxListIndent(pPr, styleDef, ctx.numbering)
    : undefined;
  return {
    styleDef,
    meta: {
      ...(styleId ? { styleId } : {}),
      headingLevel,
      align: parseAlign(jc ? getXmlAttr(jc.header, "w:val") : null) ?? styleDef.align ?? "left",
      spaceBefore: readTwipsAttr(pPr, "w:spacing", "w:before", styleDef.spaceBefore ?? 0),
      spaceAfter: readTwipsAttr(pPr, "w:spacing", "w:after", styleDef.spaceAfter ?? 6),
      ...boxProps,
      indentLeft: listIndent ?? boxProps.indentLeft,
      ...parseParaFlowFlags(pPr, styleDef),
      firstLineIndent: resolveFirstLineIndent(pPr, styleDef),
      ...(tabs ? { tabs } : {}),
      defaultFontSize: styleDef.fontSize ?? ctx.docDefaults.fontSize ?? 11,
      listMarker: resolveDocxListMarker(
        pPr,
        styleDef,
        ctx.numbering,
        ctx.listCounters,
        ctx.warnings,
      ),
    },
  };
}

function parseParagraphBlocks(
  pXml: string,
  ctx: ParseContext,
  cellStyleOverride?: Partial<DocxStyleDef>,
) {
  const pPr = matchTagBlocks(pXml, "w:pPr")[0]?.body ?? "";
  const sectBlock = matchTagBlocks(pPr, "w:sectPr")[0];
  const sectPr = sectBlock ? parseSectPrElement(sectBlock.body) : undefined;
  const { meta, styleDef } = buildParagraphMeta(pPr, ctx);
  const mergedStyle = cellStyleOverride ? { ...styleDef, ...cellStyleOverride } : styleDef;
  const { segments, preBreakExtras, postBreakExtras } = collectParagraphRuns(
    pXml,
    ctx,
    mergedStyle,
  );
  const blocks = buildParagraphBlocksFromSegments(
    segments,
    meta,
    preBreakExtras.length > 0 || postBreakExtras.length > 0,
  );
  const stampAlign = (arr: DocxBlock[]) =>
    arr.map((b) =>
      b.kind === "image" && !b.floating && meta.align !== "left" ? { ...b, align: meta.align } : b,
    );
  const i = blocks.findIndex((b) => b.kind === "pageBreak");
  const pre = stampAlign(preBreakExtras);
  const post = stampAlign(postBreakExtras);
  const ordered =
    i === -1
      ? [...blocks, ...pre, ...post]
      : [...blocks.slice(0, i), ...pre, ...blocks.slice(i), ...post];
  return {
    blocks: ordered,
    ...(sectPr ? { sectPr } : {}),
    ...(sectBlock ? { sectPrXml: sectBlock.body } : {}),
  };
}

function parseTable(tblXml: string, ctx: ParseContext): DocxTable {
  const cb = (pXml: string, o?: Partial<DocxStyleDef>) => parseParagraphBlocks(pXml, ctx, o).blocks;
  return parseDocxTable(tblXml, cb, ctx.tableStyles);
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

function collectDocxImagePaths(blocks: DocxBlock[]): string[] {
  return blocks.flatMap((blk) => {
    if (blk.kind === "image") return [blk.mediaPath];
    if (blk.kind !== "table") return [];
    return blk.rows.flatMap((row) =>
      row.flatMap((cell) =>
        (cell.media ?? []).filter((m) => m.kind === "image").map((m) => m.mediaPath),
      ),
    );
  });
}

function resolvePageBackground(docXml: string, settingsXml: string): string | undefined {
  const bgColorRaw = getXmlAttr(matchTagBlocks(docXml, "w:background")[0]?.header ?? "", "w:color");
  const showBg = settingsXml
    ? resolveToggle(settingsXml, "w:displayBackgroundShape", false)
    : false;
  return showBg && bgColorRaw && /^[0-9a-fA-F]{6}$/.test(bgColorRaw) ? `#${bgColorRaw}` : undefined;
}

export async function parseDocxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<DocxParsedDocument> {
  const entries = listZipEntries(bytes);
  const budget = createZipReadBudget();
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
  const { docPath, relsPath } = await resolveDocxMainPartPath(bytes, byName, budget);
  const docXml =
    (await readOptionalText(bytes, byName, docPath, budget)) ||
    (docPath !== "word/document.xml"
      ? await readOptionalText(bytes, byName, "word/document.xml", budget)
      : "");
  if (!docXml)
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Missing ${docPath} inside DOCX archive.`);
  const [relsXml, stylesXml, numberingXml, commentsXml, footnotesXml, endnotesXml, settingsXml] =
    await Promise.all(
      [
        relsPath,
        "word/styles.xml",
        "word/numbering.xml",
        "word/comments.xml",
        "word/footnotes.xml",
        "word/endnotes.xml",
        "word/settings.xml",
      ].map((p) => readOptionalText(bytes, byName, p, budget)),
    );
  const { media, charts } = await readDocxMediaAndCharts(entries, bytes, budget);
  const rels = relsXml ? parseRelationships(relsXml) : new Map<string, DocxRelationship>();
  const ps: ReturnType<typeof parseStylesWithDefaults> = stylesXml
    ? parseStylesWithDefaults(stylesXml)
    : { styles: new Map(), tableStyles: new Map(), docDefaults: { headingLevel: null } };
  const ctx: ParseContext = {
    rels,
    styles: ps.styles,
    tableStyles: ps.tableStyles,
    docDefaults: ps.docDefaults,
    defaultParagraphStyleId: ps.defaultParagraphStyleId,
    numbering: numberingXml ? parseNumbering(numberingXml) : new Map(),
    listCounters: new Map(),
    charts,
    warnings: [],
  };
  const bodyXml = matchTagBlocks(docXml, "w:body")[0]?.body ?? docXml;
  const lastSect = matchTagBlocks(bodyXml, "w:sectPr").at(-1);
  const sectSetup = parseSectPrElement(lastSect?.body ?? "");
  const hasMultipleSections = matchTagBlocks(bodyXml, "w:sectPr").length > 1;
  const hasStyles = Boolean(stylesXml && /<w:style\b/i.test(stylesXml));
  const wasmBlocks = hasMultipleSections
    ? null
    : tryParseDocxStreamWithWasm(fileName, bodyXml, rels, hasStyles);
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
        (tblXml) => parseTable(tblXml, ctx),
        lastSect?.body,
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
    ...buildOptionalDocxParts(footnotesXml, endnotesXml, warnings),
  };
}

function buildOptionalDocxParts(footnotesXml: string, endnotesXml: string, warnings: string[]) {
  return {
    ...(footnotesXml ? { footnotes: parseFootnotesXml(footnotesXml, "w:footnote") } : {}),
    ...(endnotesXml ? { endnotes: parseFootnotesXml(endnotesXml, "w:endnote") } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
