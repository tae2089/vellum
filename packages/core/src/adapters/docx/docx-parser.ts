import { VellumError } from "../../errors.js";
import {
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
} from "../office-zip.js";
import {
  extractShapeFromRun,
  parseColumnCount,
  parseFootnotesXml,
  parseVMerge,
} from "./docx-notes.js";
import {
  DEFAULT_RUN_STYLE,
  type DocxBlock,
  type DocxImageBlock,
  type DocxParagraph,
  type DocxParsedDocument,
  type DocxRelationship,
  type DocxRun,
  type DocxRunStyle,
  type DocxStyleDef,
  type DocxTable,
  type DocxTableCell,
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
  parseSectPr,
  parseStyles,
} from "./docx-xml.js";

const HIGHLIGHT_MAP: Record<string, string> = {
  yellow: "#fef08a",
  green: "#bbf7d0",
  cyan: "#bae6fd",
  magenta: "#f5d0fe",
  red: "#fecaca",
  lightgray: "#e5e7eb",
  darkgray: "#9ca3af",
};

const EMU_PER_PT = 12700;

interface ParseContext {
  rels: Map<string, DocxRelationship>;
  styles: Map<string, DocxStyleDef>;
  numbering: Map<string, "bullet" | "decimal">;
  listCounters: Map<string, number>;
}

function resolveWordPath(target: string): string {
  const clean = target.replace(/^\/+/, "");
  return clean.startsWith("word/") ? clean : `word/${clean}`;
}

function isTruthyToggle(xml: string, tag: string): boolean {
  const block = matchTagBlocks(xml, tag)[0];
  if (!block) return false;
  const val = getXmlAttr(block.header, "w:val")?.toLowerCase();
  return val !== "false" && val !== "0" && val !== "none";
}

function parseRunStyle(rPrXml: string, styleDef?: DocxStyleDef): DocxRunStyle {
  const szBlock = matchTagBlocks(rPrXml, "w:sz")[0];
  const szRaw = szBlock ? getXmlAttr(szBlock.header, "w:val") : null;
  const parsedSize = szRaw ? Number.parseInt(szRaw, 10) / 2 : Number.NaN;
  const colorBlock = matchTagBlocks(rPrXml, "w:color")[0];
  const hlBlock = matchTagBlocks(rPrXml, "w:highlight")[0];
  const hlRaw = hlBlock ? getXmlAttr(hlBlock.header, "w:val")?.toLowerCase() : null;
  const fontBlock = matchTagBlocks(rPrXml, "w:rFonts")[0];
  const fontFamily =
    (fontBlock &&
      (getXmlAttr(fontBlock.header, "w:eastAsia") ??
        getXmlAttr(fontBlock.header, "w:ascii") ??
        getXmlAttr(fontBlock.header, "w:hAnsi"))) ||
    DEFAULT_RUN_STYLE.fontFamily;

  return {
    bold: isTruthyToggle(rPrXml, "w:b") || Boolean(styleDef?.bold),
    italic: isTruthyToggle(rPrXml, "w:i"),
    underline: isTruthyToggle(rPrXml, "w:u"),
    strike: isTruthyToggle(rPrXml, "w:strike"),
    fontSize:
      Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : (styleDef?.fontSize ?? 11),
    color:
      normalizeHexColor(colorBlock ? getXmlAttr(colorBlock.header, "w:val") : null) ??
      styleDef?.color ??
      DEFAULT_RUN_STYLE.color,
    highlight: hlRaw ? (HIGHLIGHT_MAP[hlRaw] ?? null) : null,
    fontFamily,
  };
}

function extractImageFromRun(runXml: string, ctx: ParseContext): DocxImageBlock | null {
  const blip = matchTagBlocks(runXml, "a:blip")[0];
  if (!blip) return null;
  const embedId = getXmlAttr(blip.header, "r:embed");
  if (!embedId) return null;
  const rel = ctx.rels.get(embedId);
  if (!rel) return null;
  const extent = matchTagBlocks(runXml, "wp:extent")[0];
  const cx = Number.parseInt(extent ? (getXmlAttr(extent.header, "cx") ?? "0") : "0", 10);
  const cy = Number.parseInt(extent ? (getXmlAttr(extent.header, "cy") ?? "0") : "0", 10);
  const widthPt = cx > 0 ? cx / EMU_PER_PT : 180;
  const heightPt = cy > 0 ? cy / EMU_PER_PT : 110;
  const docPr = matchTagBlocks(runXml, "wp:docPr")[0];
  const floating = runXml.includes("<wp:anchor");
  return {
    kind: "image",
    mediaPath: resolveWordPath(rel.target),
    widthPt,
    heightPt,
    alt: docPr ? (getXmlAttr(docPr.header, "descr") ?? undefined) : undefined,
    ...(floating ? { floating: true } : {}),
  };
}

function parseRunItems(
  xml: string,
  ctx: ParseContext,
  styleDef: DocxStyleDef | undefined,
  hyperlink: string | undefined,
  runs: DocxRun[],
  extras: DocxBlock[],
): void {
  for (const r of matchTagBlocks(xml, "w:r")) {
    const rPr = matchTagBlocks(r.body, "w:rPr")[0]?.body ?? "";
    const style = parseRunStyle(rPr, styleDef);
    const img = extractImageFromRun(r.body, ctx);
    if (img) {
      extras.push(img);
    }
    const shape = extractShapeFromRun(r.body);
    if (shape) {
      extras.push(shape);
    }
    const br = matchTagBlocks(r.body, "w:br")[0];
    if (br && getXmlAttr(br.header, "w:type") === "page") {
      extras.push({ kind: "pageBreak" });
    }
    const textParts: string[] = [];
    for (const t of matchTagBlocks(r.body, "w:t")) {
      textParts.push(decodeXmlEntities(t.body));
    }
    const text = textParts.join("");
    if (text.length > 0) {
      runs.push({ text, style, ...(hyperlink ? { hyperlink } : {}) });
    }
  }
}

function readTwipsAttr(xml: string, tag: string, attr: string, fallback: number): number {
  const block = matchTagBlocks(xml, tag)[0];
  const raw = block ? getXmlAttr(block.header, attr) : null;
  const num = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(num) ? num / 20 : fallback;
}

function resolveListMarker(pPr: string, ctx: ParseContext): string | undefined {
  const numPr = matchTagBlocks(pPr, "w:numPr")[0]?.body;
  const numIdBlock = numPr ? matchTagBlocks(numPr, "w:numId")[0] : undefined;
  const numId = numIdBlock ? getXmlAttr(numIdBlock.header, "w:val") : null;
  if (!numId) return undefined;
  const kind = ctx.numbering.get(numId) ?? "bullet";
  if (kind === "bullet") return "•";
  const next = (ctx.listCounters.get(numId) ?? 0) + 1;
  ctx.listCounters.set(numId, next);
  return `${next}.`;
}

function collectParagraphRuns(
  pXml: string,
  ctx: ParseContext,
  styleDef: DocxStyleDef | undefined,
): { runs: DocxRun[]; extras: DocxBlock[] } {
  const runs: DocxRun[] = [];
  const extras: DocxBlock[] = [];
  let cursor = 0;
  for (const link of matchTagBlocks(pXml, "w:hyperlink")) {
    if (link.start > cursor) {
      parseRunItems(pXml.slice(cursor, link.start), ctx, styleDef, undefined, runs, extras);
    }
    const rId = getXmlAttr(link.header, "r:id");
    parseRunItems(
      link.body,
      ctx,
      styleDef,
      rId ? ctx.rels.get(rId)?.target : undefined,
      runs,
      extras,
    );
    cursor = link.end;
  }
  if (cursor < pXml.length) {
    parseRunItems(pXml.slice(cursor), ctx, styleDef, undefined, runs, extras);
  }
  return { runs, extras };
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
  const align =
    parseAlign(jcBlock ? getXmlAttr(jcBlock.header, "w:val") : null) ?? styleDef?.align ?? "left";
  const spaceBefore = readTwipsAttr(pPr, "w:spacing", "w:before", 0);
  const spaceAfter = readTwipsAttr(pPr, "w:spacing", "w:after", 6);
  const indentLeft = readTwipsAttr(pPr, "w:ind", "w:left", 0);
  const pageBreakBefore = isTruthyToggle(pPr, "w:pageBreakBefore");
  const listMarker = resolveListMarker(pPr, ctx);
  const { runs, extras } = collectParagraphRuns(pXml, ctx, styleDef);

  const results: DocxBlock[] = [];
  if (runs.length > 0 || listMarker) {
    const paragraph: DocxParagraph = {
      kind: "paragraph",
      runs,
      headingLevel,
      align,
      indentLeft,
      spaceBefore,
      spaceAfter,
      ...(listMarker ? { listMarker } : {}),
      ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
    };
    results.push(paragraph);
  }
  results.push(...extras);
  return results;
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
