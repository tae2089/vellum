import { VellumError } from "../../errors.js";
import {
  formatOmmlToPlainText,
  type OoxmlChart,
  parseOmmlMath,
  parseOoxmlChartXml,
} from "../office-charts-omml.js";
import { DOCX_MAX_BLOCKS, DOCX_MAX_TABLES } from "../office-limits.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import {
  extractChartFromRun,
  extractImageFromRun,
  extractShapeFromRun,
  parseColumnCount,
  parseFootnotesXml,
  resolveWordPath,
} from "./docx-notes.js";
import { parseDocxTable } from "./docx-table-parser.js";
import type {
  DocxBlock,
  DocxParagraph,
  DocxParsedDocument,
  DocxRelationship,
  DocxRun,
  DocxRunStyle,
  DocxStyleDef,
  DocxTable,
} from "./docx-types.js";
import { DEFAULT_RUN_STYLE } from "./docx-types.js";
import {
  decodeXmlEntities,
  extractPlainText,
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseComments,
  parseNumbering,
  parseRelationships,
  parseRunStyle,
  parseSectPr,
  parseStyles,
  readTwipsAttr,
  resolveToggle,
} from "./docx-xml.js";

interface ParseContext {
  rels: Map<string, DocxRelationship>;
  styles: Map<string, DocxStyleDef>;
  numbering: Map<string, "bullet" | "decimal">;
  listCounters: Map<string, number>;
  charts: Map<string, OoxmlChart>;
}

type ParagraphSegment = { kind: "runs"; runs: DocxRun[] } | { kind: "pageBreak" };

function appendRunText(
  textParts: string[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  currentRuns: DocxRun[],
): void {
  const text = textParts.join("");
  textParts.length = 0;
  if (text.length > 0) {
    currentRuns.push({ text, style, ...(hyperlink ? { hyperlink } : {}) });
  }
}

function parseSingleRunBody(
  runBody: string,
  style: DocxRunStyle,
  hyperlink: string | undefined,
  getCurrentRuns: () => DocxRun[],
  segments: ParagraphSegment[],
): void {
  const inlinePattern = /<w:(t|tab|br)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:\1>)/g;
  const textParts: string[] = [];
  let match = inlinePattern.exec(runBody);
  while (match !== null) {
    const tag = match[1];
    if (tag === "t") textParts.push(decodeXmlEntities(match[3] ?? ""));
    else if (tag === "tab") textParts.push("\t");
    else if (tag === "br") {
      if (getXmlAttr(match[2] ?? "", "w:type") === "page") {
        appendRunText(textParts, style, hyperlink, getCurrentRuns());
        segments.push({ kind: "pageBreak" });
      } else {
        textParts.push("\n");
      }
    }
    match = inlinePattern.exec(runBody);
  }
  appendRunText(textParts, style, hyperlink, getCurrentRuns());
}

function stripAlternateContentFallbacks(xml: string): string {
  return xml.replace(
    /<mc:AlternateContent\b[^>]*>([\s\S]*?)<\/mc:AlternateContent>/g,
    (_full, inner: string) =>
      /<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/.exec(inner)?.[1] ??
      /<mc:Fallback\b[^>]*>([\s\S]*?)<\/mc:Fallback>/.exec(inner)?.[1] ??
      "",
  );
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
    const style = parseRunStyle(matchTagBlocks(node.body, "w:rPr")[0]?.body ?? "", styleDef);
    const target = segments.some((s) => s.kind === "pageBreak") ? postBreakExtras : preBreakExtras;
    const img = extractImageFromRun(node.body, ctx.rels);
    if (img) target.push(img);
    const chart = extractChartFromRun(node.body, ctx.rels, ctx.charts);
    if (chart) target.push(chart);
    const shape = extractShapeFromRun(node.body);
    if (shape) target.push(shape);
    parseSingleRunBody(node.body, style, hyperlink, getCurrentRuns, segments);
  }
}

function resetDeeperCounters(counters: Map<string, number>, numId: string, ilvl: number): void {
  const prefix = `${numId}:`;
  for (const key of counters.keys()) {
    if (key.startsWith(prefix) && Number.parseInt(key.slice(prefix.length), 10) > ilvl) {
      counters.delete(key);
    }
  }
}

function resolveListMarker(pPr: string, ctx: ParseContext): string | undefined {
  const numPr = matchTagBlocks(pPr, "w:numPr")[0]?.body;
  const numId = numPr
    ? getXmlAttr(matchTagBlocks(numPr, "w:numId")[0]?.header ?? "", "w:val")
    : null;
  if (!numId || numId === "0") return undefined;
  const ilvlRaw = Number.parseInt(
    getXmlAttr(numPr ? (matchTagBlocks(numPr, "w:ilvl")[0]?.header ?? "") : "", "w:val") ?? "0",
    10,
  );
  const ilvl = Number.isFinite(ilvlRaw) && ilvlRaw >= 0 ? ilvlRaw : 0;
  const kind = ctx.numbering.get(`${numId}:${ilvl}`) ?? ctx.numbering.get(numId) ?? "bullet";
  if (kind === "bullet") return "•";
  resetDeeperCounters(ctx.listCounters, numId, ilvl);
  const next = (ctx.listCounters.get(`${numId}:${ilvl}`) ?? 0) + 1;
  ctx.listCounters.set(`${numId}:${ilvl}`, next);
  return `${next}.`;
}

function collectParagraphRuns(pXml: string, ctx: ParseContext, styleDef: DocxStyleDef | undefined) {
  const segments: ParagraphSegment[] = [];
  const preBreakExtras: DocxBlock[] = [];
  const postBreakExtras: DocxBlock[] = [];
  const cleanP = stripAlternateContentFallbacks(pXml);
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

interface ParagraphMeta {
  headingLevel: number | null;
  align: DocxParagraph["align"];
  indentLeft: number;
  spaceBefore: number;
  spaceAfter: number;
  pageBreakBefore: boolean;
  listMarker?: string;
}

function createParagraphFromMeta(
  runs: DocxRun[],
  meta: ParagraphMeta,
  isFirst: boolean,
): DocxParagraph {
  return {
    kind: "paragraph",
    runs,
    headingLevel: isFirst ? meta.headingLevel : null,
    align: meta.align,
    indentLeft: meta.indentLeft,
    spaceBefore: isFirst ? meta.spaceBefore : 0,
    spaceAfter: meta.spaceAfter,
    ...(isFirst && meta.listMarker ? { listMarker: meta.listMarker } : {}),
    ...(isFirst && meta.pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
}

function buildParagraphBlocksFromSegments(
  segments: ParagraphSegment[],
  meta: ParagraphMeta,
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
  if (isFirstPara && meta.listMarker) {
    results.push(createParagraphFromMeta([], meta, true));
  }
  return results;
}

function parseParagraphBlocks(pXml: string, ctx: ParseContext): DocxBlock[] {
  const pPr = matchTagBlocks(pXml, "w:pPr")[0]?.body ?? "";
  const pStyleBlock = matchTagBlocks(pPr, "w:pStyle")[0];
  const styleId = pStyleBlock ? getXmlAttr(pStyleBlock.header, "w:val") : null;
  const styleDef = styleId ? ctx.styles.get(styleId) : undefined;
  const headingMatch = styleId ? /heading(\d+)/i.exec(styleId) : null;
  const headingLevel =
    styleDef?.headingLevel ?? (headingMatch ? Number.parseInt(headingMatch[1] ?? "1", 10) : null);

  const jcBlock = matchTagBlocks(pPr, "w:jc")[0];
  const meta: ParagraphMeta = {
    headingLevel,
    align:
      parseAlign(jcBlock ? getXmlAttr(jcBlock.header, "w:val") : null) ?? styleDef?.align ?? "left",
    spaceBefore: readTwipsAttr(pPr, "w:spacing", "w:before", 0),
    spaceAfter: readTwipsAttr(pPr, "w:spacing", "w:after", 6),
    indentLeft: readTwipsAttr(pPr, "w:ind", "w:left", 0),
    pageBreakBefore: resolveToggle(pPr, "w:pageBreakBefore"),
    listMarker: resolveListMarker(pPr, ctx),
  };
  const { segments, preBreakExtras, postBreakExtras } = collectParagraphRuns(pXml, ctx, styleDef);
  const blocks = buildParagraphBlocksFromSegments(segments, meta);
  const breakIdx = blocks.findIndex((b) => b.kind === "pageBreak");
  if (breakIdx === -1) return [...blocks, ...preBreakExtras, ...postBreakExtras];
  return [
    ...blocks.slice(0, breakIdx),
    ...preBreakExtras,
    ...blocks.slice(breakIdx),
    ...postBreakExtras,
  ];
}

function parseTable(tblXml: string, ctx: ParseContext): DocxTable {
  return parseDocxTable(tblXml, (pXml) =>
    parseParagraphBlocks(pXml, ctx).filter((blk): blk is DocxParagraph => blk.kind === "paragraph"),
  );
}

function parseBodyBlocks(bodyXml: string, ctx: ParseContext): DocxBlock[] {
  const blocks: DocxBlock[] = [];
  const tbls = matchTagBlocks(bodyXml, "w:tbl");
  if (tbls.length > DOCX_MAX_TABLES) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX tables exceed ${DOCX_MAX_TABLES}.`);
  }
  let cursor = 0;

  const parseSegment = (segment: string) => {
    for (const p of matchTagBlocks(segment, "w:p")) {
      blocks.push(...parseParagraphBlocks(p.full, ctx));
      if (blocks.length > DOCX_MAX_BLOCKS) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX blocks exceed ${DOCX_MAX_BLOCKS}.`);
      }
    }
  };

  for (const tbl of tbls) {
    if (tbl.start > cursor) {
      parseSegment(bodyXml.slice(cursor, tbl.start));
    }
    blocks.push(parseTable(tbl.full, ctx));
    cursor = tbl.end;
  }
  if (cursor < bodyXml.length) {
    parseSegment(bodyXml.slice(cursor));
  }
  return blocks;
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

async function readHeaderFooterText(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  bodyXml: string,
  rels: Map<string, DocxRelationship>,
  refTag: "w:headerReference" | "w:footerReference",
  budget: ZipReadBudget,
): Promise<string> {
  const ref = matchTagBlocks(bodyXml, refTag)[0];
  const target = ref ? rels.get(getXmlAttr(ref.header, "r:id") ?? "")?.target : undefined;
  if (!target) return "";
  return extractPlainText(await readOptionalText(bytes, byName, resolveWordPath(target), budget));
}

export async function parseDocxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<DocxParsedDocument> {
  const entries = listZipEntries(bytes);
  const budget = createZipReadBudget();
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
  const docXml = await readOptionalText(bytes, byName, "word/document.xml", budget);
  if (!docXml) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Missing word/document.xml inside DOCX archive.");
  }

  const [relsXml, stylesXml, numberingXml, commentsXml, footnotesXml, endnotesXml] =
    await Promise.all([
      readOptionalText(bytes, byName, "word/_rels/document.xml.rels", budget),
      readOptionalText(bytes, byName, "word/styles.xml", budget),
      readOptionalText(bytes, byName, "word/numbering.xml", budget),
      readOptionalText(bytes, byName, "word/comments.xml", budget),
      readOptionalText(bytes, byName, "word/footnotes.xml", budget),
      readOptionalText(bytes, byName, "word/endnotes.xml", budget),
    ]);

  const media = new Map<string, Uint8Array>();
  const charts = new Map<string, OoxmlChart>();
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.startsWith("word/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry, { budget }));
    } else if (/^word\/charts\/.*\.xml$/.test(lower)) {
      charts.set(lower, parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget })));
    }
  }

  const rels = relsXml ? parseRelationships(relsXml) : new Map<string, DocxRelationship>();
  const ctx: ParseContext = {
    rels,
    styles: stylesXml ? parseStyles(stylesXml) : new Map<string, DocxStyleDef>(),
    numbering: numberingXml
      ? parseNumbering(numberingXml)
      : new Map<string, "bullet" | "decimal">(),
    listCounters: new Map<string, number>(),
    charts,
  };

  const bodyXml = matchTagBlocks(docXml, "w:body")[0]?.body ?? docXml;
  const blocks = parseBodyBlocks(bodyXml, ctx);
  const columnCount = parseColumnCount(bodyXml);
  const pageSetup = { ...parseSectPr(bodyXml), ...(columnCount > 1 ? { columnCount } : {}) };
  const [headerText, footerText] = await Promise.all([
    readHeaderFooterText(bytes, byName, bodyXml, rels, "w:headerReference", budget),
    readHeaderFooterText(bytes, byName, bodyXml, rels, "w:footerReference", budget),
  ]);

  return {
    title: fileName || "DOCX Document",
    pageSetup,
    blocks,
    headerText,
    footerText,
    media,
    comments: commentsXml ? parseComments(commentsXml) : [],
    ...(footnotesXml ? { footnotes: parseFootnotesXml(footnotesXml, "w:footnote") } : {}),
    ...(endnotesXml ? { endnotes: parseFootnotesXml(endnotesXml, "w:endnote") } : {}),
  };
}
