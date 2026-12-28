import { getXmlAttr } from "../docx/docx-xml.js";
import { XLSX_MAX_ROWS } from "../office-limits.js";
import { exemptFromRowFit } from "./xlsx-cell/row-fit.js";
import { isTruthyXmlAttr } from "./xlsx-cols.js";
import { XLSX_MAX_ROWS_PER_PAGE } from "./xlsx-renderer.js";
import type { XlsxHiddenSummary, XlsxSheet } from "./xlsx-types.js";

const PX_PER_POINT = 1.333;

interface StoredRow {
  row: number;
  hidden: boolean;
  heightPx?: number;
  custom: boolean;
}

function* storedRows(xml: string): Generator<StoredRow> {
  let next = 0;
  for (const [header] of xml.matchAll(/<(?:\w+:)?row(?=[\s/>])[^<>]*>/g)) {
    const r = Number.parseInt(getXmlAttr(header, "r") ?? "", 10);
    const row = r > 0 ? r - 1 : next;
    next = row + 1;
    if (row >= XLSX_MAX_ROWS) continue;
    const points = Number.parseFloat(getXmlAttr(header, "ht") ?? "");
    const hidden = points === 0 || isTruthyXmlAttr(getXmlAttr(header, "hidden"));
    yield {
      row,
      hidden,
      custom: points > 0 && isTruthyXmlAttr(getXmlAttr(header, "customHeight")),
      ...(points > 0 ? { heightPx: Math.max(1, Math.round(points * PX_PER_POINT)) } : {}),
    };
  }
}

function hidesUnstoredRows(xml: string): boolean {
  const format = /<(?:\w+:)?sheetFormatPr\b[^<>]*>/.exec(xml)?.[0];
  return format !== undefined && isTruthyXmlAttr(getXmlAttr(format, "zeroHeight"));
}

function hideUnstoredRows(rows: number, stored: ReadonlySet<number>, hidden: Set<number>): void {
  for (let row = 0; row < rows; row++) if (!stored.has(row)) hidden.add(row);
}

function dropCellsInRows(sheet: XlsxSheet, rows: ReadonlySet<number>): void {
  if (rows.size === 0) return;
  for (const [key, cell] of sheet.cells) if (rows.has(cell.row)) sheet.cells.delete(key);
}

/** Applies the row sizes the file stores, whichever parser read the cells (#2676, #2677, #2701). */
export function applyStoredRowSizes(
  sheet: XlsxSheet,
  xml: string,
  hiddenSummary: XlsxHiddenSummary,
): void {
  const hiddenRows = new Set(sheet.hiddenRows);
  const alreadyHidden = hiddenRows.size;
  const rowHeights = new Map(sheet.rowHeights);
  const stored = new Set<number>();
  const emptied = new Set<number>();
  const customRows = new Set<number>();
  // Empty rows below the data are shown to the end of its page, but never add pages of their own.
  const shownRows = Math.ceil(sheet.rows / XLSX_MAX_ROWS_PER_PAGE) * XLSX_MAX_ROWS_PER_PAGE;
  const zeroHeight = hidesUnstoredRows(xml);
  for (const { row, hidden, heightPx, custom } of storedRows(xml)) {
    if (custom) customRows.add(row);
    if (zeroHeight) stored.add(row);
    if (hidden) {
      if (!hiddenRows.has(row)) emptied.add(row);
      hiddenRows.add(row);
      continue;
    }
    if (heightPx !== undefined) rowHeights.set(row, heightPx);
    if (row < shownRows) sheet.rows = Math.max(sheet.rows, row + 1);
  }
  if (zeroHeight) hideUnstoredRows(sheet.rows, stored, hiddenRows);
  dropCellsInRows(sheet, emptied);
  exemptFromRowFit(sheet, customRows);
  hiddenSummary.hiddenRowCount += hiddenRows.size - alreadyHidden;
  if (hiddenRows.size > 0) sheet.hiddenRows = hiddenRows;
  if (rowHeights.size > 0) sheet.rowHeights = rowHeights;
}
