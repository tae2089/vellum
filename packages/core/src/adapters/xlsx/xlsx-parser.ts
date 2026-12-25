import { VellumError } from "../../errors.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import {
  XLSX_MAX_COLS,
  XLSX_MAX_MERGES_PER_SHEET,
  XLSX_MAX_ROWS,
  XLSX_MAX_SHEETS,
  XLSX_MAX_TOTAL_CELLS,
} from "../office-limits.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import {
  formatXlsxNumber,
  parseXlsxStyles,
  stripPhoneticRuns,
  type XlsxParsedStyles,
} from "./xlsx-format.js";
import type {
  XlsxCell,
  XlsxCellRawType,
  XlsxHiddenSummary,
  XlsxMergeRange,
  XlsxParsedWorkbook,
  XlsxSheet,
} from "./xlsx-types.js";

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
  const blocks = matchTagBlocks(stripPhoneticRuns(xml), tag);
  return blocks.map((b) => decodeXmlEntities(b.body.replace(/<[^>]+>/g, ""))).join("");
}

function parseSharedStrings(xml: string): string[] {
  return matchTagBlocks(xml, "si").map((si) => extractTagText(stripPhoneticRuns(si.body), "t"));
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
  const startRow = Math.min(start.row, end.row);
  const startCol = Math.min(start.col, end.col);
  const endRow = Math.max(start.row, end.row);
  const endCol = Math.max(start.col, end.col);
  if (endRow >= XLSX_MAX_ROWS || endCol >= XLSX_MAX_COLS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX merge range "${ref}" exceeds Excel row/column limits.`,
    );
  }
  return { startRow, startCol, endRow, endCol };
}

function isTruthyXmlAttr(value: string | null): boolean {
  if (!value) return false;
  const lower = value.trim().toLowerCase();
  return lower === "1" || lower === "true";
}

function parseColMeta(xml: string): { widths: Map<number, number>; hiddenCols: Set<number> } {
  const widths = new Map<number, number>();
  const hiddenCols = new Set<number>();
  for (const col of matchTagBlocks(xml, "col")) {
    const min = Number.parseInt(getXmlAttr(col.header, "min") ?? "0", 10);
    const max = Number.parseInt(getXmlAttr(col.header, "max") ?? String(min), 10);
    const w = Number.parseFloat(getXmlAttr(col.header, "width") ?? "0");
    const hidden = isTruthyXmlAttr(getXmlAttr(col.header, "hidden"));
    if (min > 0) {
      for (let i = min; i <= Math.min(max, min + 64); i++) {
        if (hidden) hiddenCols.add(i - 1);
        else if (w > 0) widths.set(i - 1, Math.max(48, Math.min(320, Math.round(w * 7.5))));
      }
    }
  }
  return { widths, hiddenCols };
}

function parseCellBlock(
  header: string,
  body: string,
  fallbackRow: number,
  fallbackCol: number,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
): XlsxCell {
  const refAttr = getXmlAttr(header, "r") ?? `${colIndexToLetters(fallbackCol)}${fallbackRow + 1}`;
  const { row, col } = parseCellRef(refAttr);
  const tAttr = getXmlAttr(header, "t");
  const rawType: XlsxCellRawType =
    tAttr === "s" || tAttr === "b" || tAttr === "str" || tAttr === "inlineStr" ? tAttr : "n";
  const sAttr = Number.parseInt(getXmlAttr(header, "s") ?? "-1", 10);
  const style = sAttr >= 0 ? styles.xfs[sAttr] : undefined;
  const formulaBlock = matchTagBlocks(body, "f")[0];
  const rawValue = resolveCellValue(rawType, body, sharedStrings);
  const value =
    rawType === "n" ? formatXlsxNumber(rawValue, style?.numFmtId, styles.customFormats) : rawValue;
  return {
    row,
    col,
    ref: refAttr,
    value,
    rawType,
    ...(formulaBlock ? { formula: decodeXmlEntities(formulaBlock.body.trim()) } : {}),
    ...(style?.bold ? { bold: true } : {}),
    ...(style?.fill ? { fill: style.fill } : {}),
    ...(style?.align ? { align: style.align } : {}),
  };
}

function parseWorksheetCells(
  rowBlock: { header: string; body: string },
  nextRow: number,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  hiddenCols: ReadonlySet<number>,
  budget: { remainingCells: number },
  cells: Map<string, XlsxCell>,
): { rowIdx: number; maxRow: number; maxCol: number } {
  const rowIdxAttr = getXmlAttr(rowBlock.header, "r");
  const parsedRow = rowIdxAttr ? Number.parseInt(rowIdxAttr, 10) : Number.NaN;
  const rowIdx = Number.isFinite(parsedRow) && parsedRow > 0 ? parsedRow - 1 : nextRow;
  if (rowIdx >= XLSX_MAX_ROWS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX row index (${rowIdx + 1}) exceeds Excel limit (${XLSX_MAX_ROWS}).`,
    );
  }
  let maxRow = rowIdx;
  let maxCol = 0;
  let nextCol = 0;
  for (const c of matchTagBlocks(rowBlock.body, "c")) {
    if (budget.remainingCells <= 0) {
      break;
    }
    const cell = parseCellBlock(c.header, c.body, rowIdx, nextCol, sharedStrings, styles);
    if (cell.row >= XLSX_MAX_ROWS || cell.col >= XLSX_MAX_COLS) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `XLSX cell "${cell.ref}" exceeds Excel row/column limits.`,
      );
    }
    nextCol = cell.col + 1;
    if (hiddenCols.has(cell.col)) continue;
    budget.remainingCells -= 1;
    cells.set(`${cell.row}:${cell.col}`, cell);
    maxRow = Math.max(maxRow, cell.row);
    maxCol = Math.max(maxCol, cell.col);
  }
  return { rowIdx, maxRow, maxCol };
}

function parseWorksheet(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  budget: { remainingCells: number },
  hiddenSummary: XlsxHiddenSummary,
): XlsxSheet {
  const cells = new Map<string, XlsxCell>();
  const merges: XlsxMergeRange[] = [];
  let maxRow = 0;
  let maxCol = 0;
  const { widths: colWidths, hiddenCols } = parseColMeta(xml);
  hiddenSummary.hiddenColCount += hiddenCols.size;

  const mergeBlocks = matchTagBlocks(xml, "mergeCell");
  if (mergeBlocks.length > XLSX_MAX_MERGES_PER_SHEET) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX sheet "${name}" merge count exceeds limit (${XLSX_MAX_MERGES_PER_SHEET}).`,
    );
  }
  for (const mc of mergeBlocks) {
    const ref = getXmlAttr(mc.header, "ref");
    const parsed = ref ? parseMergeRange(ref) : null;
    if (!parsed) continue;
    merges.push(parsed);
    maxRow = Math.max(maxRow, parsed.endRow);
    maxCol = Math.max(maxCol, parsed.endCol);
  }

  let nextRow = 0;
  for (const rowBlock of matchTagBlocks(xml, "row")) {
    if (isTruthyXmlAttr(getXmlAttr(rowBlock.header, "hidden"))) {
      hiddenSummary.hiddenRowCount += 1;
      nextRow += 1;
      continue;
    }
    const res = parseWorksheetCells(
      rowBlock,
      nextRow,
      sharedStrings,
      styles,
      hiddenCols,
      budget,
      cells,
    );
    nextRow = res.rowIdx + 1;
    maxRow = Math.max(maxRow, res.maxRow);
    maxCol = Math.max(maxCol, res.maxCol);
  }

  return {
    name,
    rows: Math.max(1, maxRow + 1),
    cols: Math.max(1, maxCol + 1),
    cells,
    merges,
    colWidths,
  };
}

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

async function loadWorkbookSheets(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  wbXml: string,
  rels: Map<string, string>,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  hiddenSummary: XlsxHiddenSummary,
  budget: ZipReadBudget,
): Promise<XlsxSheet[]> {
  const sheetTags = matchTagBlocks(wbXml, "sheet");
  if (sheetTags.length > XLSX_MAX_SHEETS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX sheet count (${sheetTags.length}) exceeds limit (${XLSX_MAX_SHEETS}).`,
    );
  }
  const sheets: XlsxSheet[] = [];
  const cellBudget = { remainingCells: XLSX_MAX_TOTAL_CELLS };
  for (let i = 0; i < sheetTags.length; i++) {
    const tag = sheetTags[i];
    if (!tag) continue;
    const name = getXmlAttr(tag.header, "name") ?? `Sheet${i + 1}`;
    const state = (getXmlAttr(tag.header, "state") ?? "visible").trim().toLowerCase();
    if (state === "hidden" || state === "veryhidden") {
      hiddenSummary.hiddenSheets.push(name);
      continue;
    }
    const rId = getXmlAttr(tag.header, "r:id") ?? "";
    const sheetEntry = findEntry(entries, rels.get(rId) ?? `xl/worksheets/sheet${i + 1}.xml`);
    if (!sheetEntry) continue;
    const xml = await readZipEntryText(bytes, sheetEntry, { budget });
    sheets.push(parseWorksheet(name, xml, sharedStrings, styles, cellBudget, hiddenSummary));
  }
  return sheets;
}

export async function parseXlsxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<XlsxParsedWorkbook> {
  const entries = listZipEntries(bytes);
  const budget = createZipReadBudget();
  const title = fileName.replace(/\.xlsx$/i, "") || "Workbook";
  const sharedEntry = findEntry(entries, "xl/sharedStrings.xml");
  const stylesEntry = findEntry(entries, "xl/styles.xml");
  const relsEntry = findEntry(entries, "xl/_rels/workbook.xml.rels");
  const wbEntry = findEntry(entries, "xl/workbook.xml");
  const sharedStrings = sharedEntry
    ? parseSharedStrings(await readZipEntryText(bytes, sharedEntry, { budget }))
    : [];
  const styles: XlsxParsedStyles = stylesEntry
    ? parseXlsxStyles(await readZipEntryText(bytes, stylesEntry, { budget }))
    : { xfs: [], customFormats: new Map() };
  const rels = relsEntry
    ? parseWorkbookRels(await readZipEntryText(bytes, relsEntry, { budget }))
    : new Map();
  const hiddenSummary: XlsxHiddenSummary = {
    hiddenSheets: [],
    hiddenRowCount: 0,
    hiddenColCount: 0,
  };
  const sheets = wbEntry
    ? await loadWorkbookSheets(
        bytes,
        entries,
        await readZipEntryText(bytes, wbEntry, { budget }),
        rels,
        sharedStrings,
        styles,
        hiddenSummary,
        budget,
      )
    : [];
  return { title, sheets, hiddenSummary };
}
