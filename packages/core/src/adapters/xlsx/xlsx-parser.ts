import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { listZipEntries, readZipEntryText, type ZipEntryMeta } from "../office-zip.js";
import type {
  XlsxCell,
  XlsxCellRawType,
  XlsxMergeRange,
  XlsxParsedWorkbook,
  XlsxSheet,
} from "./xlsx-types.js";

interface StyleInfo {
  bold?: boolean;
  fill?: string;
  align?: "left" | "center" | "right";
}

export function colIndexToLetters(col: number): string {
  let num = col + 1;
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return out;
}

export function parseCellRef(ref: string): { row: number; col: number } {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return { row: 0, col: 0 };
  const letters = (match[1] ?? "A").toUpperCase();
  let col = 0;
  for (const ch of letters) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  const row = Math.max(0, Number.parseInt(match[2] ?? "1", 10) - 1);
  return { row, col: Math.max(0, col - 1) };
}

function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = `${base}/${target}`.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function extractTagText(xml: string, tag: string): string {
  const blocks = matchTagBlocks(xml, tag);
  return blocks.map((b) => decodeXmlEntities(b.body.replace(/<[^>]+>/g, ""))).join("");
}

function parseSharedStrings(xml: string): string[] {
  return matchTagBlocks(xml, "si").map((si) => extractTagText(si.body, "t"));
}

function normalizeArgb(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^#/, "").trim();
  const rgb = clean.length === 8 ? clean.slice(2) : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(rgb) || rgb.toUpperCase() === "000000") return undefined;
  return `#${rgb.toLowerCase()}`;
}

function parseCellStyles(xml: string): StyleInfo[] {
  const fontsBlock = matchTagBlocks(xml, "fonts")[0];
  const boldFonts = fontsBlock
    ? matchTagBlocks(fontsBlock.body, "font").map((f) =>
        /<b(?:\s+val="(?!0|false)[^"]*")?\s*\/?>/.test(f.body),
      )
    : [];

  const fillsBlock = matchTagBlocks(xml, "fills")[0];
  const fillColors = fillsBlock
    ? matchTagBlocks(fillsBlock.body, "fill").map((f) => {
        const fg = matchTagBlocks(f.body, "fgColor")[0];
        return fg ? normalizeArgb(getXmlAttr(fg.header, "rgb")) : undefined;
      })
    : [];

  const xfsBlock = matchTagBlocks(xml, "cellXfs")[0];
  if (!xfsBlock) return [];
  return matchTagBlocks(xfsBlock.body, "xf").map((xf) => {
    const fontId = Number.parseInt(getXmlAttr(xf.header, "fontId") ?? "0", 10);
    const fillId = Number.parseInt(getXmlAttr(xf.header, "fillId") ?? "0", 10);
    const alignBlock = matchTagBlocks(xf.body, "alignment")[0];
    const h = alignBlock ? getXmlAttr(alignBlock.header, "horizontal") : null;
    const align = h === "center" || h === "right" || h === "left" ? h : undefined;
    return {
      bold: boldFonts[fontId] || undefined,
      fill: fillColors[fillId],
      align,
    };
  });
}

function parseWorkbookRels(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (id && target) rels.set(id, normalizeZipPath("xl", target));
  }
  return rels;
}

function resolveCellValue(rawType: XlsxCellRawType, body: string, sharedStrings: string[]): string {
  if (rawType === "inlineStr") {
    return extractTagText(body, "t");
  }
  const v = extractTagText(body, "v");
  if (rawType === "s") {
    const idx = Number.parseInt(v, 10);
    return Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
  }
  if (rawType === "b") return v === "1" ? "TRUE" : "FALSE";
  return v;
}

function parseMergeRange(ref: string): XlsxMergeRange | null {
  const [a, b] = ref.split(":");
  if (!a || !b) return null;
  const start = parseCellRef(a);
  const end = parseCellRef(b);
  return {
    startRow: Math.min(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endRow: Math.max(start.row, end.row),
    endCol: Math.max(start.col, end.col),
  };
}

function parseColWidths(xml: string): Map<number, number> {
  const widths = new Map<number, number>();
  for (const col of matchTagBlocks(xml, "col")) {
    const min = Number.parseInt(getXmlAttr(col.header, "min") ?? "0", 10);
    const max = Number.parseInt(getXmlAttr(col.header, "max") ?? String(min), 10);
    const w = Number.parseFloat(getXmlAttr(col.header, "width") ?? "0");
    if (min > 0 && w > 0) {
      for (let i = min; i <= Math.min(max, min + 64); i++) {
        widths.set(i - 1, Math.max(48, Math.min(320, Math.round(w * 7.5))));
      }
    }
  }
  return widths;
}

function parseCellBlock(
  header: string,
  body: string,
  fallbackRow: number,
  fallbackCol: number,
  sharedStrings: string[],
  styles: StyleInfo[],
): XlsxCell {
  const refAttr = getXmlAttr(header, "r") ?? `${colIndexToLetters(fallbackCol)}${fallbackRow + 1}`;
  const { row, col } = parseCellRef(refAttr);
  const tAttr = getXmlAttr(header, "t");
  const rawType: XlsxCellRawType =
    tAttr === "s" || tAttr === "b" || tAttr === "str" || tAttr === "inlineStr" ? tAttr : "n";
  const sAttr = Number.parseInt(getXmlAttr(header, "s") ?? "-1", 10);
  const style = sAttr >= 0 ? styles[sAttr] : undefined;
  const formulaBlock = matchTagBlocks(body, "f")[0];
  return {
    row,
    col,
    ref: refAttr,
    value: resolveCellValue(rawType, body, sharedStrings),
    rawType,
    ...(formulaBlock ? { formula: decodeXmlEntities(formulaBlock.body.trim()) } : {}),
    ...(style?.bold ? { bold: true } : {}),
    ...(style?.fill ? { fill: style.fill } : {}),
    ...(style?.align ? { align: style.align } : {}),
  };
}

function parseWorksheet(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: StyleInfo[],
): XlsxSheet {
  const cells = new Map<string, XlsxCell>();
  const merges: XlsxMergeRange[] = [];
  let maxRow = 0;
  let maxCol = 0;

  for (const mc of matchTagBlocks(xml, "mergeCell")) {
    const ref = getXmlAttr(mc.header, "ref");
    const parsed = ref ? parseMergeRange(ref) : null;
    if (!parsed) continue;
    merges.push(parsed);
    maxRow = Math.max(maxRow, parsed.endRow);
    maxCol = Math.max(maxCol, parsed.endCol);
  }

  let nextRow = 0;
  for (const rowBlock of matchTagBlocks(xml, "row")) {
    const rowIdxAttr = getXmlAttr(rowBlock.header, "r");
    const parsedRow = rowIdxAttr ? Number.parseInt(rowIdxAttr, 10) : Number.NaN;
    const rowIdx = Number.isFinite(parsedRow) && parsedRow > 0 ? parsedRow - 1 : nextRow;
    nextRow = rowIdx + 1;
    let nextCol = 0;
    for (const c of matchTagBlocks(rowBlock.body, "c")) {
      const cell = parseCellBlock(c.header, c.body, rowIdx, nextCol, sharedStrings, styles);
      nextCol = cell.col + 1;
      cells.set(`${cell.row}:${cell.col}`, cell);
      maxRow = Math.max(maxRow, cell.row);
      maxCol = Math.max(maxCol, cell.col);
    }
  }

  return {
    name,
    rows: Math.max(1, maxRow + 1),
    cols: Math.max(1, maxCol + 1),
    cells,
    merges,
    colWidths: parseColWidths(xml),
  };
}

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

export async function parseXlsxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<XlsxParsedWorkbook> {
  const entries = listZipEntries(bytes);
  const title = fileName.replace(/\.xlsx$/i, "") || "Workbook";

  const sharedEntry = findEntry(entries, "xl/sharedStrings.xml");
  const sharedStrings = sharedEntry
    ? parseSharedStrings(await readZipEntryText(bytes, sharedEntry))
    : [];

  const stylesEntry = findEntry(entries, "xl/styles.xml");
  const styles = stylesEntry ? parseCellStyles(await readZipEntryText(bytes, stylesEntry)) : [];

  const relsEntry = findEntry(entries, "xl/_rels/workbook.xml.rels");
  const rels = relsEntry
    ? parseWorkbookRels(await readZipEntryText(bytes, relsEntry))
    : new Map<string, string>();

  const wbEntry = findEntry(entries, "xl/workbook.xml");
  const sheets: XlsxSheet[] = [];
  if (wbEntry) {
    const wbXml = await readZipEntryText(bytes, wbEntry);
    const sheetTags = matchTagBlocks(wbXml, "sheet");
    for (let i = 0; i < sheetTags.length; i++) {
      const tag = sheetTags[i];
      if (!tag) continue;
      const name = getXmlAttr(tag.header, "name") ?? `Sheet${i + 1}`;
      const rId = getXmlAttr(tag.header, "r:id") ?? "";
      const path = rels.get(rId) ?? `xl/worksheets/sheet${i + 1}.xml`;
      const sheetEntry = findEntry(entries, path);
      if (!sheetEntry) continue;
      sheets.push(
        parseWorksheet(name, await readZipEntryText(bytes, sheetEntry), sharedStrings, styles),
      );
    }
  }

  return { title, sheets };
}
