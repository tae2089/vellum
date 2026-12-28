import type { TextSpan } from "../../types.js";
import { consumeXlsxLayoutWork, type XlsxLayoutBudget } from "./xlsx-caps.js";
import {
  computeXlsxColumnLayout,
  MAX_XLSX_CANVAS_DIM,
  type XlsxColumnLayout,
} from "./xlsx-layout.js";
import { appendShapeSpans } from "./xlsx-overlays.js";
import { getCachedConditionalFillMap } from "./xlsx-page-render.js";
import { measureXlsxTextRows } from "./xlsx-text-layout.js";
import { registerXlsxCellSearch } from "./xlsx-text-search.js";
import type { XlsxCell, XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";
import { visibleCell } from "./xlsx-view-value.js";

export const XLSX_BANNER_H = 34;
export const XLSX_DEFAULT_ROW_H = 26;
export const XLSX_DEFAULT_COL_W = 104;

export const XLSX_MAX_ROWS_PER_PAGE = 400;
export { computeXlsxColumnLayout, MAX_XLSX_CANVAS_DIM, type XlsxColumnLayout };

export interface XlsxGridLayout {
  width: number;
  height: number;
  rowStart: number;
  rowEnd: number;
  truncatedCols: boolean;
  rowHeaderW: number;
  colHeaderH: number;
  rowHeaderX: number;
  colXs: number[];
  colWidths: number[];
  rowYs: number[];
  rowHeights: number[];
  mergeByOrigin: Map<string, XlsxMergeRange>;
  hiddenCells: Set<string>;
  /** Columns shown on this page (end exclusive) when a manual break splits the sheet. */
  visibleCols?: [start: number, end: number];
}

function markMergeHiddenCells(
  merge: XlsxMergeRange,
  safeStart: number,
  safeEnd: number,
  maxRenderedCol: number,
  hiddenCells: Set<string>,
): number {
  const startR = Math.max(merge.startRow, safeStart);
  const endR = Math.min(merge.endRow, safeEnd - 1);
  const endC = Math.min(merge.endCol, maxRenderedCol);
  if ((endR - startR + 1) * (endC - merge.startCol + 1) > 50_000) return 0;
  let added = 0;
  for (let r = startR; r <= endR; r++) {
    for (let c = merge.startCol; c <= endC; c++) {
      if (r !== merge.startRow || c !== merge.startCol) {
        hiddenCells.add(`${r}:${c}`);
        added += 1;
      }
    }
  }
  return added;
}

function collectMergeVisibility(
  merges: readonly XlsxMergeRange[],
  safeStart: number,
  safeEnd: number,
  maxRenderedCol: number,
  sheetName: string,
  budget?: XlsxLayoutBudget,
): { mergeByOrigin: Map<string, XlsxMergeRange>; hiddenCells: Set<string> } {
  const mergeByOrigin = new Map<string, XlsxMergeRange>();
  const hiddenCells = new Set<string>();
  let pendingWork = 0;
  for (const m of merges) {
    if (m.endRow < safeStart || m.startRow >= safeEnd || m.startCol > maxRenderedCol) continue;
    mergeByOrigin.set(`${m.startRow}:${m.startCol}`, m);
    pendingWork += 1 + markMergeHiddenCells(m, safeStart, safeEnd, maxRenderedCol, hiddenCells);
    if (budget && pendingWork >= 10_000) {
      consumeXlsxLayoutWork(budget, pendingWork, sheetName);
      pendingWork = 0;
    }
  }
  if (budget && pendingWork > 0) consumeXlsxLayoutWork(budget, pendingWork, sheetName);
  return { mergeByOrigin, hiddenCells };
}

const MIN_TEXT_ROW_H = 16;

function computeRowHeightMap(
  sheet: XlsxSheet,
  cells: Iterable<XlsxCell>,
  safeStart: number,
  safeEnd: number,
  colWidths: number[],
  defaultColW: number,
  defaultRowH: number,
  fontStack: string,
): Map<number, number> {
  const heightByRow = new Map<number, number>();
  for (const source of cells) {
    const cell = visibleCell(sheet, source);
    if (cell.row < safeStart || cell.row >= safeEnd) continue;
    const fSize = cell.fontSize ?? 12;
    const explicitH = sheet.rowHeights?.get(cell.row);
    const base = explicitH ?? Math.max(defaultRowH, Math.ceil(fSize * 1.45) + 6);
    const cw = colWidths[cell.col] ?? defaultColW;
    const text = measureXlsxTextRows(cell, cw, fontStack);
    // A row stored thinner than the smallest text row is thin on purpose (#2676).
    if (explicitH !== undefined && explicitH < MIN_TEXT_ROW_H) {
      heightByRow.set(cell.row, explicitH);
      continue;
    }
    const needed = Math.max(base, text.count * Math.ceil(text.size * 1.32) + 8);
    if (needed > (heightByRow.get(cell.row) ?? 0)) heightByRow.set(cell.row, needed);
  }
  return heightByRow;
}

export function computeXlsxGridLayout(
  sheet: XlsxSheet,
  rowStart = 0,
  rowEnd = sheet.rows,
  sharedColLayout?: Pick<XlsxGridLayout, keyof XlsxGridLayout & keyof XlsxColumnLayout>,
  pageCells?: readonly XlsxCell[],
  pageMerges?: readonly XlsxMergeRange[],
  layoutBudget?: XlsxLayoutBudget,
  fontStack = "sans-serif",
): XlsxGridLayout {
  const safeStart = Math.max(0, rowStart);
  const safeEnd = Math.max(safeStart + 1, rowEnd);
  const defaultColW = sheet.defaultColWidth ?? XLSX_DEFAULT_COL_W;
  const defaultRowH = sheet.defaultRowHeight ?? XLSX_DEFAULT_ROW_H;
  const colLayout = sharedColLayout ?? computeXlsxColumnLayout(sheet, defaultColW, layoutBudget);
  const { width, rowHeaderW, colHeaderH, rowHeaderX, colXs, colWidths, truncatedCols } = colLayout;

  const heightByRow = computeRowHeightMap(
    sheet,
    pageCells ?? sheet.cells.values(),
    safeStart,
    safeEnd,
    colWidths,
    defaultColW,
    defaultRowH,
    fontStack,
  );
  if (layoutBudget) consumeXlsxLayoutWork(layoutBudget, safeEnd - safeStart, sheet.name);
  const rowYs: number[] = [];
  const rowHeights: number[] = [];
  let cursorY = XLSX_BANNER_H + colHeaderH;
  for (let r = safeStart; r < safeEnd; r++) {
    const rh = sheet.hiddenRows?.has(r)
      ? 0
      : (heightByRow.get(r) ?? sheet.rowHeights?.get(r) ?? defaultRowH);
    rowYs.push(cursorY);
    rowHeights.push(rh);
    cursorY += rh;
  }

  const { mergeByOrigin, hiddenCells } = collectMergeVisibility(
    pageMerges ?? sheet.merges,
    safeStart,
    safeEnd,
    colWidths.length - 1,
    sheet.name,
    layoutBudget,
  );

  return {
    width,
    height: Math.max(595, cursorY + 24),
    rowStart: safeStart,
    rowEnd: safeEnd,
    truncatedCols,
    rowHeaderW,
    colHeaderH,
    rowHeaderX,
    colXs,
    colWidths,
    rowYs,
    rowHeights,
    mergeByOrigin,
    hiddenCells,
  };
}

export function resolveXlsxCellRect(
  layout: XlsxGridLayout,
  row: number,
  col: number,
  merge?: XlsxMergeRange,
): { x: number; y: number; w: number; h: number } {
  return cellRect(layout, row, col, merge);
}

function cellRect(
  layout: XlsxGridLayout,
  row: number,
  col: number,
  merge?: XlsxMergeRange,
): { x: number; y: number; w: number; h: number } {
  const localR = row - layout.rowStart;
  const x = layout.colXs[col] ?? layout.rowHeaderW;
  const y = layout.rowYs[localR] ?? XLSX_BANNER_H + layout.colHeaderH;
  if (!merge) {
    return {
      x,
      y,
      w: layout.colWidths[col] ?? 0,
      h: layout.rowHeights[localR] ?? 0,
    };
  }
  const endCol = Math.min(merge.endCol, layout.colWidths.length - 1);
  let minX = x;
  let maxX = x + (layout.colWidths[col] ?? 0);
  for (let c = merge.startCol; c <= endCol; c++) {
    const cx = layout.colXs[c] ?? x;
    const cw = layout.colWidths[c] ?? 0;
    minX = Math.min(minX, cx);
    maxX = Math.max(maxX, cx + cw);
  }
  const endRow = Math.min(merge.endRow, layout.rowEnd - 1);
  let h = 0;
  for (let r = merge.startRow; r <= endRow; r++) h += layout.rowHeights[r - layout.rowStart] ?? 0;
  return { x: minX, y, w: maxX - minX, h };
}

export { bucketXlsxCellsByPage } from "./xlsx-cols.js";

function appendObjectSpans(
  sheet: XlsxSheet,
  spans: TextSpan[],
  startText: string,
  layout: XlsxGridLayout,
  fontFamily?: string,
): string {
  let fullText = startText;
  const pushLabel = (label: string | undefined, fontSize: number) => {
    if (!label) return;
    const charStart = fullText.length + 1;
    fullText += ` ${label}`;
    spans.push({
      text: label,
      rect: { left: 0, top: 0, width: 0.1, height: 0.03 },
      fontSize,
      charStart,
      charEnd: fullText.length,
    });
  };
  for (const ch of sheet.charts ?? []) pushLabel(ch.chart?.title ?? ch.fallbackLabel, 12);
  fullText = appendShapeSpans(sheet, layout, spans, fullText, fontFamily);
  for (const ctrl of sheet.controls ?? []) pushLabel(ctrl.label, 11);
  return fullText;
}

export function buildXlsxPageSpans(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  pageCells?: XlsxCell[],
  sheetIndex = 0,
  fontFamily?: string,
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = sheet.name;
  const sorted =
    pageCells ??
    [...sheet.cells.values()]
      .filter((c) => c.row >= layout.rowStart && c.row < layout.rowEnd)
      .sort((a, b) => a.row - b.row || a.col - b.col);

  for (const source of sorted) {
    const cell = visibleCell(sheet, source);
    if (
      !cell.value ||
      cell.col >= layout.colWidths.length ||
      layout.hiddenCells.has(`${cell.row}:${cell.col}`)
    ) {
      continue;
    }
    const rect = cellRect(
      layout,
      cell.row,
      cell.col,
      layout.mergeByOrigin.get(`${cell.row}:${cell.col}`),
    );
    if (rect.w <= 0 || rect.h <= 0) continue;
    const charStart = fullText.length + 1;
    fullText += ` ${cell.value}`;
    const area = {
      left: rect.x / layout.width,
      top: rect.y / layout.height,
      width: rect.w / layout.width,
      height: rect.h / layout.height,
    };
    registerXlsxCellSearch(
      area,
      sheet,
      layout,
      source,
      rect,
      fontFamily,
      getCachedConditionalFillMap,
    );
    spans.push({
      text: cell.value,
      cell: { sheetIndex, row: cell.row, column: cell.col },
      rect: area,
      fontSize: cell.fontSize ?? 12,
      charStart,
      charEnd: fullText.length,
    });
  }
  fullText = appendObjectSpans(sheet, spans, fullText, layout, fontFamily);
  return { spans, fullText };
}

export { renderXlsxSheetToCanvas } from "./xlsx-page-render.js";
