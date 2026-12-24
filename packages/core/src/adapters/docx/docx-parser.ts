import { VellumError } from "../../errors.js";
import {
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
} from "../office-zip.js";
import {
  extractImageFromRun,
  extractShapeFromRun,
  parseColumnCount,
  parseFootnotesXml,
  parseVMerge,
  resolveWordPath,
} from "./docx-notes.js";
import type {
  DocxBlock,
  DocxParagraph,
  DocxParsedDocument,
  DocxRelationship,
  DocxRun,
  DocxRunStyle,
  DocxStyleDef,
  DocxTable,
  DocxTableCell,
} from "./docx-types.js";
import {
  decodeXmlEntities,
  extractPlainText,
  getXmlAttr,
  matchTagBlocks,
  normalizeHexColor,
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

function parseRunItems(
  xml: string,
  ctx: ParseContext,
  styleDef: DocxStyleDef | undefined,
  hyperlink: string | undefined,
  segments: ParagraphSegment[],
  extras: DocxBlock[],
): void {
  const getCurrentRuns = (): DocxRun[] => {
    const last = segments.at(-1);
    if (last && last.kind === "runs") return last.runs;
    const next: DocxRun[] = [];
    segments.push({ kind: "runs", runs: next });
    return next;
  };
  for (const r of matchTagBlocks(xml, "w:r")) {
    const rPr = matchTagBlocks(r.body, "w:rPr")[0]?.body ?? "";
    const style = parseRunStyle(rPr, styleDef);
    const img = extractImageFromRun(r.body, ctx.rels);
    if (img) extras.push(img);
    const shape = extractShapeFromRun(r.body);
    if (shape) extras.push(shape);
    parseSingleRunBody(r.body, style, hyperlink, getCurrentRuns, segments);
  }
}

function resolveListMarker(pPr: string, ctx: ParseContext): string | undefined {
  const numPr = matchTagBlocks(pPr, "w:numPr")[0]?.body;
  const numIdBlock = numPr ? matchTagBlocks(numPr, "w:numId")[0] : undefined;
  const numId = numIdBlock ? getXmlAttr(numIdBlock.header, "w:val") : null;
  if (!numId || numId === "0") return undefined;
  const ilvlBlock = numPr ? matchTagBlocks(numPr, "w:ilvl")[0] : undefined;
  const ilvlRaw = ilvlBlock ? Number.parseInt(getXmlAttr(ilvlBlock.header, "w:val") ?? "0", 10) : 0;
  const ilvl = Number.isFinite(ilvlRaw) && ilvlRaw >= 0 ? ilvlRaw : 0;
  const kind = ctx.numbering.get(`${numId}:${ilvl}`) ?? ctx.numbering.get(numId) ?? "bullet";
  if (kind === "bullet") return "•";
  const counterKey = `${numId}:${ilvl}`;
  const next = (ctx.listCounters.get(counterKey) ?? 0) + 1;
  ctx.listCounters.set(counterKey, next);
  return `${next}.`;
}

function collectParagraphRuns(
  pXml: string,
  ctx: ParseContext,
  styleDef: DocxStyleDef | undefined,
): { segments: ParagraphSegment[]; extras: DocxBlock[] } {
  const segments: ParagraphSegment[] = [];
  const extras: DocxBlock[] = [];
  let cursor = 0;
  for (const link of matchTagBlocks(pXml, "w:hyperlink")) {
    if (link.start > cursor) {
      parseRunItems(pXml.slice(cursor, link.start), ctx, styleDef, undefined, segments, extras);
    }
    const rId = getXmlAttr(link.header, "r:id");
    parseRunItems(
      link.body,
      ctx,
      styleDef,
      rId ? ctx.rels.get(rId)?.target : undefined,
      segments,
      extras,
    );
    cursor = link.end;
  }
  if (cursor < pXml.length) {
    parseRunItems(pXml.slice(cursor), ctx, styleDef, undefined, segments, extras);
  }
  return { segments, extras };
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
  const { segments, extras } = collectParagraphRuns(pXml, ctx, styleDef);
  return [...buildParagraphBlocksFromSegments(segments, meta), ...extras];
}

function parseTableCell(tcXml: string, ctx: ParseContext): DocxTableCell {
  const tcPr = matchTagBlocks(tcXml, "w:tcPr")[0]?.body ?? "";
  const spanBlock = matchTagBlocks(tcPr, "w:gridSpan")[0];
  const rawSpan = spanBlock ? (getXmlAttr(spanBlock.header, "w:val") ?? "1") : "1";
  const colSpan = Math.max(1, Number.parseInt(rawSpan, 10));
  const shdBlock = matchTagBlocks(tcPr, "w:shd")[0];
  const shading =
    normalizeHexColor(shdBlock ? getXmlAttr(shdBlock.header, "w:fill") : null) ?? undefined;
  const vMerge = parseVMerge(tcPr);
  const paragraphs: DocxParagraph[] = [];
  for (const p of matchTagBlocks(tcXml, "w:p")) {
    for (const blk of parseParagraphBlocks(p.full, ctx)) {
      if (blk.kind === "paragraph") paragraphs.push(blk);
    }
  }
  return {
    paragraphs,
    colSpan,
    ...(vMerge ? { vMerge } : {}),
    ...(shading ? { shading } : {}),
  };
}

function parseTable(tblXml: string, ctx: ParseContext): DocxTable {
  const grid = matchTagBlocks(tblXml, "w:tblGrid")[0]?.body ?? "";
  const colWidths = matchTagBlocks(grid, "w:gridCol").map((col) => {
    const raw = Number.parseInt(getXmlAttr(col.header, "w:w") ?? "0", 10);
    return raw > 0 ? raw / 20 : 120;
  });

  const rows: DocxTableCell[][] = [];
  for (const tr of matchTagBlocks(tblXml, "w:tr")) {
    const cells = matchTagBlocks(tr.body, "w:tc").map((tc) => parseTableCell(tc.body, ctx));
    if (cells.length > 0) rows.push(cells);
  }
  return { kind: "table", colWidths, rows };
}

function parseBodyBlocks(bodyXml: string, ctx: ParseContext): DocxBlock[] {
  const blocks: DocxBlock[] = [];
  const tbls = matchTagBlocks(bodyXml, "w:tbl");
  let cursor = 0;

  const parseSegment = (segment: string) => {
    for (const p of matchTagBlocks(segment, "w:p")) {
      blocks.push(...parseParagraphBlocks(p.full, ctx));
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
): Promise<string> {
  const entry = byName.get(name.toLowerCase());
  return entry ? readZipEntryText(bytes, entry) : "";
}

async function readHeaderFooterText(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  bodyXml: string,
  rels: Map<string, DocxRelationship>,
  refTag: "w:headerReference" | "w:footerReference",
): Promise<string> {
  const ref = matchTagBlocks(bodyXml, refTag)[0];
  const target = ref ? rels.get(getXmlAttr(ref.header, "r:id") ?? "")?.target : undefined;
  if (!target) return "";
  return extractPlainText(await readOptionalText(bytes, byName, resolveWordPath(target)));
}

export async function parseDocxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<DocxParsedDocument> {
  const entries = listZipEntries(bytes);
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
  const docXml = await readOptionalText(bytes, byName, "word/document.xml");
  if (!docXml) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Missing word/document.xml inside DOCX archive.");
  }

  const [relsXml, stylesXml, numberingXml, commentsXml, footnotesXml, endnotesXml] =
    await Promise.all([
      readOptionalText(bytes, byName, "word/_rels/document.xml.rels"),
      readOptionalText(bytes, byName, "word/styles.xml"),
      readOptionalText(bytes, byName, "word/numbering.xml"),
      readOptionalText(bytes, byName, "word/comments.xml"),
      readOptionalText(bytes, byName, "word/footnotes.xml"),
      readOptionalText(bytes, byName, "word/endnotes.xml"),
    ]);

  const rels = relsXml ? parseRelationships(relsXml) : new Map<string, DocxRelationship>();
  const ctx: ParseContext = {
    rels,
    styles: stylesXml ? parseStyles(stylesXml) : new Map<string, DocxStyleDef>(),
    numbering: numberingXml
      ? parseNumbering(numberingXml)
      : new Map<string, "bullet" | "decimal">(),
    listCounters: new Map<string, number>(),
  };

  const bodyXml = matchTagBlocks(docXml, "w:body")[0]?.body ?? docXml;
  const blocks = parseBodyBlocks(bodyXml, ctx);
  const columnCount = parseColumnCount(bodyXml);
  const pageSetup = { ...parseSectPr(bodyXml), ...(columnCount > 1 ? { columnCount } : {}) };
  const [headerText, footerText] = await Promise.all([
    readHeaderFooterText(bytes, byName, bodyXml, rels, "w:headerReference"),
    readHeaderFooterText(bytes, byName, bodyXml, rels, "w:footerReference"),
  ]);

  const media = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name.toLowerCase().startsWith("word/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry));
    }
  }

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
