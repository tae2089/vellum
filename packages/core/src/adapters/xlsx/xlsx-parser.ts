import { VellumError } from "../../errors.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseConditionalFormatting } from "../office-charts-omml.js";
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
import { parseXlsxSheetCharts } from "./xlsx-charts.js";
import {
  colIndexToLetters,
  isColHidden,
  parseCellRef,
  parseColMeta,
  resolveXlsxColWidth,
} from "./xlsx-cols.js";

export { colIndexToLetters, parseCellRef, resolveXlsxColWidth };

import {
  formatXlsxNumber,
  parseXlsxStyles,
  stripPhoneticRuns,
  type XlsxParsedStyles,
} from "./xlsx-format.js";
import type {
  XlsxCell,
  XlsxCellRawType,
  XlsxColHiddenRange,
  XlsxHiddenSummary,
  XlsxMergeRange,
  XlsxParsedWorkbook,
  XlsxSheet,
} from "./xlsx-types.js";

function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${base}/${target}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function extractTagText(xml: string, tag: string): string {
  return matchTagBlocks(stripPhoneticRuns(xml), tag)
    .map((b) => decodeXmlEntities(b.body.replace(/<[^>]+>/g, "")))
    .join("");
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
  if (rawType === "inlineStr") return extractTagText(body, "t");
  const v = extractTagText(body, "v");
  if (rawType === "s") {
    const idx = Number.parseInt(v, 10);
    return Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
  }
  return rawType === "b" ? (v === "1" ? "TRUE" : "FALSE") : v;
}

function parseMergeRange(ref: string): XlsxMergeRange | null {
  const [a, b] = ref.split(":");
  if (!a || !b) return null;
  const s = parseCellRef(a);
  const e = parseCellRef(b);
  const startRow = Math.min(s.row, e.row);
  const startCol = Math.min(s.col, e.col);
  const endRow = Math.max(s.row, e.row);
  const endCol = Math.max(s.col, e.col);
  if (endRow >= XLSX_MAX_ROWS || endCol >= XLSX_MAX_COLS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX merge range "${ref}" exceeds Excel row/column limits.`,
    );
  }
  return { startRow, startCol, endRow, endCol };
}

function isTruthyXmlAttr(value: string | null): boolean {
  const lower = value?.trim().toLowerCase();
  return lower === "1" || lower === "true";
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
    ...(style?.color ? { color: style.color } : {}),
    ...(style?.fontSize ? { fontSize: style.fontSize } : {}),
    ...(style?.align ? { align: style.align } : {}),
  };
}

function parseWorksheetCells(
  rowBlock: { header: string; body: string },
  nextRow: number,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  hiddenCols: ReadonlySet<number>,
  hiddenRanges: readonly XlsxColHiddenRange[],
  budget: { remainingCells: number; usedCells: number; omittedCells: number },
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
      budget.omittedCells += 1;
      continue;
    }
    const cell = parseCellBlock(c.header, c.body, rowIdx, nextCol, sharedStrings, styles);
    if (cell.row >= XLSX_MAX_ROWS || cell.col >= XLSX_MAX_COLS) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `XLSX cell "${cell.ref}" exceeds Excel row/column limits.`,
      );
    }
    nextCol = cell.col + 1;
    if (isColHidden(hiddenCols, hiddenRanges, cell.col)) continue;
    budget.remainingCells -= 1;
    budget.usedCells += 1;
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
  sheetCap: number,
  hiddenSummary: XlsxHiddenSummary,
): { sheet: XlsxSheet; usedCells: number; omittedCells: number } {
  const cells = new Map<string, XlsxCell>();
  const merges: XlsxMergeRange[] = [];
  let maxRow = 0;
  let maxCol = 0;
  const colMeta = parseColMeta(xml);
  hiddenSummary.hiddenColCount += colMeta.hiddenColCount;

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

  const budget = { remainingCells: sheetCap, usedCells: 0, omittedCells: 0 };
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
      colMeta.hiddenCols,
      colMeta.hiddenRanges,
      budget,
      cells,
    );
    nextRow = res.rowIdx + 1;
    maxRow = Math.max(maxRow, res.maxRow);
    maxCol = Math.max(maxCol, res.maxCol);
  }

  const conditionalRules = parseConditionalFormatting(xml);
  return {
    usedCells: budget.usedCells,
    omittedCells: budget.omittedCells,
    sheet: {
      name,
      rows: Math.max(1, maxRow + 1),
      cols: Math.max(1, maxCol + 1),
      cells,
      merges,
      colWidths: colMeta.widths,
      ...(colMeta.widthRanges.length > 0 ? { colWidthRanges: colMeta.widthRanges } : {}),
      ...(colMeta.hiddenRanges.length > 0 ? { hiddenColRanges: colMeta.hiddenRanges } : {}),
      ...(conditionalRules.length > 0 ? { conditionalRules } : {}),
      ...(budget.omittedCells > 0
        ? { truncatedCells: true, omittedCellCount: budget.omittedCells }
        : {}),
    },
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
  warnings: string[],
  budget: ZipReadBudget,
): Promise<XlsxSheet[]> {
  const sheetTags = matchTagBlocks(wbXml, "sheet");
  if (sheetTags.length > XLSX_MAX_SHEETS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX sheet count (${sheetTags.length}) exceeds limit (${XLSX_MAX_SHEETS}).`,
    );
  }
  const visibleTags = sheetTags.filter((tag, i) => {
    const state = (getXmlAttr(tag.header, "state") ?? "visible").trim().toLowerCase();
    if (state === "hidden" || state === "veryhidden") {
      hiddenSummary.hiddenSheets.push(getXmlAttr(tag.header, "name") ?? `Sheet${i + 1}`);
      return false;
    }
    return true;
  });
  const minPerSheet = Math.floor(XLSX_MAX_TOTAL_CELLS / Math.max(1, visibleTags.length));
  let remainingTotal = XLSX_MAX_TOTAL_CELLS;
  const sheets: XlsxSheet[] = [];

  for (let i = 0; i < visibleTags.length; i++) {
    const tag = visibleTags[i];
    if (!tag) continue;
    const name = getXmlAttr(tag.header, "name") ?? `Sheet${i + 1}`;
    const rId = getXmlAttr(tag.header, "r:id") ?? "";
    const sheetPath = rels.get(rId) ?? `xl/worksheets/sheet${i + 1}.xml`;
    const sheetEntry = findEntry(entries, sheetPath);
    if (!sheetEntry) continue;
    const xml = await readZipEntryText(bytes, sheetEntry, { budget });
    const reserve = minPerSheet * (visibleTags.length - 1 - i);
    const sheetCap = Math.max(1, remainingTotal - reserve);
    const parsed = parseWorksheet(name, xml, sharedStrings, styles, sheetCap, hiddenSummary);
    remainingTotal = Math.max(0, remainingTotal - parsed.usedCells);
    if (parsed.omittedCells > 0) {
      warnings.push(
        `Sheet "${name}" truncated: omitted ${parsed.omittedCells} cell(s) beyond display limit.`,
      );
    }
    const { charts, warnings: chartWarnings } = await parseXlsxSheetCharts(
      bytes,
      entries,
      sheetEntry.name,
      xml,
      budget,
    );
    if (charts.length > 0) {
      parsed.sheet.charts = charts;
      for (const ch of charts) {
        parsed.sheet.rows = Math.max(parsed.sheet.rows, ch.toRow + 1);
        parsed.sheet.cols = Math.max(parsed.sheet.cols, ch.toCol + 1);
      }
    }
    warnings.push(...chartWarnings);
    sheets.push(parsed.sheet);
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
  const themeEntry = findEntry(entries, "xl/theme/theme1.xml");
  const relsEntry = findEntry(entries, "xl/_rels/workbook.xml.rels");
  const wbEntry = findEntry(entries, "xl/workbook.xml");
  const sharedStrings = sharedEntry
    ? parseSharedStrings(await readZipEntryText(bytes, sharedEntry, { budget }))
    : [];
  const themeXml = themeEntry ? await readZipEntryText(bytes, themeEntry, { budget }) : undefined;
  const styles: XlsxParsedStyles = stylesEntry
    ? parseXlsxStyles(await readZipEntryText(bytes, stylesEntry, { budget }), themeXml)
    : { xfs: [], customFormats: new Map() };
  const rels = relsEntry
    ? parseWorkbookRels(await readZipEntryText(bytes, relsEntry, { budget }))
    : new Map();
  const hiddenSummary: XlsxHiddenSummary = {
    hiddenSheets: [],
    hiddenRowCount: 0,
    hiddenColCount: 0,
  };
  const warnings: string[] = [];
  const sheets = wbEntry
    ? await loadWorkbookSheets(
        bytes,
        entries,
        await readZipEntryText(bytes, wbEntry, { budget }),
        rels,
        sharedStrings,
        styles,
        hiddenSummary,
        warnings,
        budget,
      )
    : [];
  return { title, sheets, hiddenSummary, ...(warnings.length > 0 ? { warnings } : {}) };
}
