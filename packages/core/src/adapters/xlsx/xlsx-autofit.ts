import type { XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";

const MAX_SCAN_ROWS = 500;
const BASE_FONT_SIZE_PT = 11;
const HORIZONTAL_PADDING_PX = 16;
const CJK_WIDTH_FACTOR = 1.75;
const CJK_CHAR_RE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff01-\uff60]/;

function estimateCellTextWidthPx(text: string, fontSizePt: number): number {
  const firstLine = text.includes("\n") ? (text.split("\n")[0] ?? "") : text;
  if (!firstLine) return 0;
  let units = 0;
  for (const ch of firstLine) {
    units += CJK_CHAR_RE.test(ch) ? CJK_WIDTH_FACTOR : 1;
  }
  const scale = Math.max(0.6, fontSizePt / BASE_FONT_SIZE_PT);
  return Math.ceil(units * 7 * scale + HORIZONTAL_PADDING_PX);
}

function isMergedCell(merges: readonly XlsxMergeRange[], row: number, col: number): boolean {
  for (const m of merges) {
    if (
      m.startCol !== m.endCol &&
      row >= m.startRow &&
      row <= m.endRow &&
      col >= m.startCol &&
      col <= m.endCol
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Estimates CJK-aware minimum column widths for non-merged, non-wrapped cells
 * across the first 500 rows so truncated labels / `###` numbers fit cleanly.
 */
export function computeAutoFitColumnWidths(
  sheet: XlsxSheet,
  defaultColW: number,
  maxAutoFitW = 360,
): Map<number, number> {
  const fitted = new Map<number, number>();
  const merges = sheet.merges ?? [];
  for (const cell of sheet.cells.values()) {
    if (cell.row >= MAX_SCAN_ROWS || cell.wrapText) continue;
    if (!cell.value || isMergedCell(merges, cell.row, cell.col)) continue;
    const width = estimateCellTextWidthPx(cell.value, cell.fontSize ?? BASE_FONT_SIZE_PT);
    const clamped = Math.min(maxAutoFitW, Math.max(defaultColW, width));
    if (clamped > (fitted.get(cell.col) ?? defaultColW)) {
      fitted.set(cell.col, clamped);
    }
  }
  return fitted;
}

/** Returns a shallow copy of `sheet` with auto-fit column widths merged as minimums. */
export function applyAutoFitColumnWidths(sheet: XlsxSheet, defaultColW: number): XlsxSheet {
  const autoWidths = computeAutoFitColumnWidths(sheet, defaultColW);
  if (autoWidths.size === 0) return sheet;
  const colWidths = new Map(sheet.colWidths);
  for (const [col, w] of autoWidths) {
    colWidths.set(col, Math.max(colWidths.get(col) ?? defaultColW, w));
  }
  return { ...sheet, colWidths };
}
