import { expandCenter } from "./xlsx-alignment.js";
import {
  drawBorderSideSegment,
  drawDiagonalBorders,
  drawXlsxCommentIndicator,
  fillXlsxCellBackground,
} from "./xlsx-cell-style-draw.js";
import { conditionalCell } from "./xlsx-cf-style.js";
import { resolveXlsxBandStyle } from "./xlsx-cols.js";
import { drawXlsxDataBar } from "./xlsx-data-bar.js";
import {
  type computeXlsxOverflowWidth,
  resolveContrastingTextColor,
  type XlsxConditionalStyle,
} from "./xlsx-overlays.js";
import { drawRichXlsxCellRuns } from "./xlsx-rich-text.js";
import { drawStyledXlsxCellLines, resolveCellTextAlign } from "./xlsx-text-draw.js";
import type { XlsxCellBorders, XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";
import { visibleCell } from "./xlsx-view-value.js";

export { wrapXlsxCellLines } from "./xlsx-text-wrap.js";

/** Draws explicit XLSX cell borders (including double & diagonal) on top of grid lines (#670, #1586). */
export function drawXlsxCellBorders(
  ctx: CanvasRenderingContext2D,
  borders: XlsxCellBorders | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (!borders) return;
  drawBorderSideSegment(ctx, borders.top, x, y, x + w, y);
  drawBorderSideSegment(ctx, borders.right, x + w, y, x + w, y + h);
  drawBorderSideSegment(ctx, borders.bottom, x, y + h, x + w, y + h);
  drawBorderSideSegment(ctx, borders.left, x, y, x, y + h);
  drawDiagonalBorders(ctx, borders, x, y, w, h);
}

export interface XlsxCellDrawGrid {
  rowStart: number;
  colWidths: number[];
  rowYs: number[];
  mergeByOrigin: Map<string, XlsxMergeRange>;
  hiddenCells: Set<string>;
}

type CellRectFn = (
  r: number,
  c: number,
  merge?: XlsxMergeRange,
) => { x: number; y: number; w: number; h: number };

function drawSingleCellBg(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxCellDrawGrid,
  r: number,
  c: number,
  cfMap: Map<string, XlsxConditionalStyle>,
  getRect: CellRectFn,
): void {
  const key = `${r}:${c}`;
  if (layout.hiddenCells.has(key)) return;
  const rect = getRect(r, c, layout.mergeByOrigin.get(key));
  if (rect.w <= 0 || rect.h <= 0) return;
  const cf = cfMap.get(key);
  const cell = sheet.cells.get(key);
  const look = cf?.bgColor
    ? { fill: cf.bgColor }
    : (cell ?? resolveXlsxBandStyle(sheet, r, c) ?? {});
  fillXlsxCellBackground(ctx, rect, look);
  drawXlsxDataBar(ctx, cf?.dataBar, rect);
  if (sheet.showGridLines !== false) ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
}

function drawSingleCellFg(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxCellDrawGrid,
  r: number,
  c: number,
  fontStack: string,
  cfMap: Map<string, XlsxConditionalStyle>,
  getRect: CellRectFn,
  defaultColW: number,
  overflowFn: typeof computeXlsxOverflowWidth,
): void {
  const key = `${r}:${c}`;
  if (layout.hiddenCells.has(key)) return;
  const cf = cfMap.get(key);
  const source = conditionalCell(sheet.cells.get(key), cf, sheet.date1904);
  const cell = visibleCell(sheet, source);
  const look = cell ?? resolveXlsxBandStyle(sheet, r, c);
  if (!cell && !look?.borders && !cf?.borders) return;
  const merge = layout.mergeByOrigin.get(key);
  const rect = getRect(r, c, merge);
  if (rect.w <= 0 || rect.h <= 0) return;
  const base = look?.borders;
  const borders = cf?.borders ? { ...base, ...cf.borders } : base;
  drawXlsxCellBorders(ctx, borders, rect.x, rect.y, rect.w, rect.h);
  if (cell?.comment) drawXlsxCommentIndicator(ctx, rect);
  if (!cell?.value) return;
  if (!merge && cell.specialAlign === "centerContinuous") expandCenter(rect, sheet, layout, r, c);
  const align = resolveCellTextAlign(cell);
  const clipW =
    align === "left" && !cell.specialAlign && !merge && !cell.wrapText
      ? overflowFn(sheet, layout as never, r, c, rect.w, defaultColW)
      : rect.w;
  const bg = cf?.bgColor ?? cell.fill;
  const color = resolveContrastingTextColor(cf?.textColor ?? cell.color, bg);
  const bold = Boolean(cell.bold);
  const fontSize = cell.fontSize ?? 12;
  if (cell.runs && cell.runs.length > 0) {
    drawRichXlsxCellRuns(
      ctx,
      cell,
      cell.runs,
      rect,
      clipW,
      align,
      fontSize,
      color,
      bg,
      fontStack,
      bold,
    );
    return;
  }
  drawStyledXlsxCellLines(ctx, cell, rect, clipW, align, fontSize, color, fontStack, bold);
}

/** Draws cell backgrounds, data bars, borders, and multi-line styled text across a sheet grid (#670). */
export function drawXlsxGridCells(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxCellDrawGrid,
  fontStack: string,
  cfMap: Map<string, XlsxConditionalStyle>,
  getRect: CellRectFn,
  defaultColW: number,
  overflowFn: typeof computeXlsxOverflowWidth,
): void {
  ctx.textBaseline = "middle";
  ctx.strokeStyle = sheet.gridColor ?? "#e2e8f0";
  ctx.lineWidth = 0.75;
  for (let lr = 0; lr < layout.rowYs.length; lr++) {
    for (let c = 0; c < layout.colWidths.length; c++) {
      drawSingleCellBg(ctx, sheet, layout, layout.rowStart + lr, c, cfMap, getRect);
    }
  }
  for (let lr = 0; lr < layout.rowYs.length; lr++) {
    for (let c = 0; c < layout.colWidths.length; c++) {
      drawSingleCellFg(
        ctx,
        sheet,
        layout,
        layout.rowStart + lr,
        c,
        fontStack,
        cfMap,
        getRect,
        defaultColW,
        overflowFn,
      );
    }
  }
}
