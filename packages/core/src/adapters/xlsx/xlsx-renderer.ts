import { VellumError } from "../../errors.js";
import type { RenderOptions, TextSpan } from "../../types.js";
import {
  buildConditionalFillMap,
  computeXlsxOverflowWidth,
  drawSheetCharts,
  resolveContrastingTextColor,
  type XlsxConditionalStyle,
} from "./xlsx-overlays.js";
import { colIndexToLetters, resolveXlsxColWidth } from "./xlsx-parser.js";
import type { XlsxCell, XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";

const ROW_HEADER_W = 42;
const COL_HEADER_H = 26;
const BANNER_H = 34;
const ROW_H = 26;
const DEFAULT_COL_W = 104;

export const XLSX_MAX_ROWS_PER_PAGE = 400;
export const MAX_XLSX_CANVAS_DIM = 16384;

export interface XlsxGridLayout {
  width: number;
  height: number;
  rowStart: number;
  rowEnd: number;
  truncatedCols: boolean;
  colXs: number[];
  colWidths: number[];
  rowYs: number[];
  rowHeights: number[];
  mergeByOrigin: Map<string, XlsxMergeRange>;
  hiddenCells: Set<string>;
}

function collectMergeVisibility(
  merges: XlsxMergeRange[],
  safeStart: number,
  safeEnd: number,
  maxRenderedCol: number,
): { mergeByOrigin: Map<string, XlsxMergeRange>; hiddenCells: Set<string> } {
  const mergeByOrigin = new Map<string, XlsxMergeRange>();
  const hiddenCells = new Set<string>();
  for (const m of merges) {
    if (m.endRow < safeStart || m.startRow >= safeEnd || m.startCol > maxRenderedCol) continue;
    mergeByOrigin.set(`${m.startRow}:${m.startCol}`, m);
    const startR = Math.max(m.startRow, safeStart);
    const endR = Math.min(m.endRow, safeEnd - 1);
    const endC = Math.min(m.endCol, maxRenderedCol);
    if ((endR - startR + 1) * (endC - m.startCol + 1) > 50_000) continue;
    for (let r = startR; r <= endR; r++) {
      for (let c = m.startCol; c <= endC; c++) {
        if (r !== m.startRow || c !== m.startCol) hiddenCells.add(`${r}:${c}`);
      }
    }
  }
  return { mergeByOrigin, hiddenCells };
}

export function computeXlsxGridLayout(
  sheet: XlsxSheet,
  rowStart = 0,
  rowEnd = sheet.rows,
): XlsxGridLayout {
  const colCount = Math.max(1, sheet.cols);
  const safeStart = Math.max(0, rowStart);
  const safeEnd = Math.max(safeStart + 1, rowEnd);
  const colWidths: number[] = [];
  const colXs: number[] = [];
  let cursorX = ROW_HEADER_W;
  let truncatedCols = false;

  for (let c = 0; c < colCount; c++) {
    const w = resolveXlsxColWidth(sheet, c, DEFAULT_COL_W);
    if (c > 0 && cursorX + w + 16 > MAX_XLSX_CANVAS_DIM) {
      truncatedCols = true;
      break;
    }
    colXs.push(cursorX);
    colWidths.push(w);
    cursorX += w;
  }

  const maxFontByRow = new Map<number, number>();
  for (const cell of sheet.cells.values()) {
    if (cell.row < safeStart || cell.row >= safeEnd || !cell.fontSize) continue;
    const prev = maxFontByRow.get(cell.row) ?? 12;
    if (cell.fontSize > prev) maxFontByRow.set(cell.row, cell.fontSize);
  }

  const rowYs: number[] = [];
  const rowHeights: number[] = [];
  let cursorY = BANNER_H + COL_HEADER_H;
  for (let r = safeStart; r < safeEnd; r++) {
    const rh = Math.max(ROW_H, Math.ceil((maxFontByRow.get(r) ?? 12) * 1.45) + 6);
    rowYs.push(cursorY);
    rowHeights.push(rh);
    cursorY += rh;
  }

  const { mergeByOrigin, hiddenCells } = collectMergeVisibility(
    sheet.merges,
    safeStart,
    safeEnd,
    colWidths.length - 1,
  );

  return {
    width: Math.max(842, cursorX + 16),
    height: Math.max(595, cursorY + 24),
    rowStart: safeStart,
    rowEnd: safeEnd,
    truncatedCols,
    colXs,
    colWidths,
    rowYs,
    rowHeights,
    mergeByOrigin,
    hiddenCells,
  };
}

function cellRect(
  layout: XlsxGridLayout,
  row: number,
  col: number,
  merge?: XlsxMergeRange,
): { x: number; y: number; w: number; h: number } {
  const localR = row - layout.rowStart;
  const x = layout.colXs[col] ?? ROW_HEADER_W;
  const y = layout.rowYs[localR] ?? BANNER_H + COL_HEADER_H;
  if (!merge) {
    return {
      x,
      y,
      w: layout.colWidths[col] ?? DEFAULT_COL_W,
      h: layout.rowHeights[localR] ?? ROW_H,
    };
  }
  const endCol = Math.min(merge.endCol, layout.colWidths.length - 1);
  let w = 0;
  for (let c = merge.startCol; c <= endCol; c++) w += layout.colWidths[c] ?? DEFAULT_COL_W;
  const endRow = Math.min(merge.endRow, layout.rowEnd - 1);
  let h = 0;
  for (let r = merge.startRow; r <= endRow; r++)
    h += layout.rowHeights[r - layout.rowStart] ?? ROW_H;
  return { x, y, w: Math.max(1, w), h: Math.max(ROW_H, h) };
}

export { bucketXlsxCellsByPage } from "./xlsx-cols.js";

export function buildXlsxPageSpans(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  pageCells?: XlsxCell[],
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = sheet.name;
  const sorted =
    pageCells ??
    [...sheet.cells.values()]
      .filter((c) => c.row >= layout.rowStart && c.row < layout.rowEnd)
      .sort((a, b) => a.row - b.row || a.col - b.col);

  for (const cell of sorted) {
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
    const charStart = fullText.length + 1;
    fullText += ` ${cell.value}`;
    spans.push({
      text: cell.value,
      rect: {
        left: rect.x / layout.width,
        top: rect.y / layout.height,
        width: rect.w / layout.width,
        height: rect.h / layout.height,
      },
      fontSize: cell.fontSize ?? 12,
      charStart,
      charEnd: fullText.length,
    });
  }
  for (const ch of sheet.charts ?? []) {
    const label = ch.chart?.title ?? ch.fallbackLabel;
    if (!label) continue;
    const charStart = fullText.length + 1;
    fullText += ` ${label}`;
    spans.push({
      text: label,
      rect: { left: 0, top: 0, width: 0.1, height: 0.03 },
      fontSize: 12,
      charStart,
      charEnd: fullText.length,
    });
  }
  return { spans, fullText };
}

function drawHeaders(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
  clampedNotice: boolean,
): void {
  ctx.fillStyle = "#eff6ff";
  ctx.fillRect(0, 0, layout.width, BANNER_H);
  ctx.fillStyle = "#1e3a8a";
  ctx.font = `700 14px ${fontStack}`;
  ctx.textBaseline = "middle";
  const rangeSuffix =
    layout.rowStart > 0 || layout.rowEnd < sheet.rows
      ? ` (rows ${layout.rowStart + 1}-${layout.rowEnd})`
      : "";
  ctx.fillText(`${sheet.name}${rangeSuffix}`, 14, BANNER_H / 2);

  if (layout.truncatedCols || clampedNotice || sheet.truncatedCells) {
    ctx.fillStyle = "#b45309";
    ctx.font = `600 11px ${fontStack}`;
    ctx.textAlign = "right";
    const msg = sheet.truncatedCells
      ? `일부 셀(${sheet.omittedCellCount ?? 0}개)이 표시 한도로 생략되었습니다`
      : "일부 열/영역이 캔버스 한도로 축약되었습니다";
    ctx.fillText(msg, layout.width - 14, BANNER_H / 2);
    ctx.textAlign = "left";
  }

  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(0, BANNER_H, layout.width, COL_HEADER_H);
  ctx.fillRect(0, BANNER_H, ROW_HEADER_W, layout.height - BANNER_H);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.font = `600 11px ${fontStack}`;
  ctx.fillStyle = "#475569";
  ctx.textAlign = "center";

  for (let c = 0; c < layout.colWidths.length; c++) {
    const x = layout.colXs[c] ?? 0;
    const w = layout.colWidths[c] ?? DEFAULT_COL_W;
    ctx.strokeRect(x, BANNER_H, w, COL_HEADER_H);
    ctx.fillText(colIndexToLetters(c), x + w / 2, BANNER_H + COL_HEADER_H / 2);
  }
  for (let r = 0; r < layout.rowYs.length; r++) {
    const y = layout.rowYs[r] ?? 0;
    const h = layout.rowHeights[r] ?? ROW_H;
    ctx.strokeRect(0, y, ROW_HEADER_W, h);
    ctx.fillText(String(layout.rowStart + r + 1), ROW_HEADER_W / 2, y + h / 2);
  }
  ctx.textAlign = "left";
}

function drawCellBackground(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  r: number,
  c: number,
  cfMap: Map<string, XlsxConditionalStyle>,
): void {
  const key = `${r}:${c}`;
  if (layout.hiddenCells.has(key)) return;
  const rect = cellRect(layout, r, c, layout.mergeByOrigin.get(key));
  const cf = cfMap.get(key);
  const bg = sheet.cells.get(key)?.fill ?? cf?.bgColor;
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }
  if (cf?.dataBar && cf.dataBar.ratio > 0) {
    ctx.fillStyle = cf.dataBar.color;
    ctx.fillRect(rect.x + 2, rect.y + 3, (rect.w - 4) * cf.dataBar.ratio, Math.max(4, rect.h - 6));
  }
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
}

function drawCellText(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  r: number,
  c: number,
  fontStack: string,
  cfMap: Map<string, XlsxConditionalStyle>,
): void {
  const key = `${r}:${c}`;
  if (layout.hiddenCells.has(key)) return;
  const cell = sheet.cells.get(key);
  if (!cell?.value) return;
  const merge = layout.mergeByOrigin.get(key);
  const rect = cellRect(layout, r, c, merge);
  const bg = cell.fill ?? cfMap.get(key)?.bgColor;
  const fontSize = cell.fontSize ?? 12;
  ctx.fillStyle = resolveContrastingTextColor(cell.color, bg);
  ctx.font = `${cell.bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
  const align = cell.align ?? (cell.rawType === "n" ? "right" : "left");
  ctx.textAlign = align;
  const tx =
    align === "center" ? rect.x + rect.w / 2 : align === "right" ? rect.x + rect.w - 8 : rect.x + 8;
  const clipW =
    align === "left" && !merge
      ? computeXlsxOverflowWidth(sheet, layout, r, c, rect.w, DEFAULT_COL_W)
      : rect.w;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, Math.max(1, clipW - 2), Math.max(1, rect.h - 2));
  ctx.clip();
  ctx.fillText(cell.value, tx, rect.y + rect.h / 2);
  ctx.restore();
}

function drawGridCells(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
  cfMap: Map<string, XlsxConditionalStyle>,
): void {
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 0.75;
  for (let localR = 0; localR < layout.rowYs.length; localR++) {
    const r = layout.rowStart + localR;
    for (let c = 0; c < layout.colWidths.length; c++)
      drawCellBackground(ctx, sheet, layout, r, c, cfMap);
  }
  for (let localR = 0; localR < layout.rowYs.length; localR++) {
    const r = layout.rowStart + localR;
    for (let c = 0; c < layout.colWidths.length; c++) {
      drawCellText(ctx, sheet, layout, r, c, fontStack, cfMap);
    }
  }
}

export function renderXlsxSheetToCanvas(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  fontFamily?: string,
): void {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const swapped = rotation === 90 || rotation === 270;
  const cssWidth = Math.max(
    1,
    Math.round((swapped ? layout.height : layout.width) * options.scale),
  );
  const cssHeight = Math.max(
    1,
    Math.round((swapped ? layout.width : layout.height) * options.scale),
  );
  const rawW = Math.max(1, Math.round(cssWidth * dpr));
  const rawH = Math.max(1, Math.round(cssHeight * dpr));
  const clampRatio = Math.min(MAX_XLSX_CANVAS_DIM / rawW, MAX_XLSX_CANVAS_DIM / rawH, 1);

  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.max(1, Math.round(rawW * clampRatio));
  canvas.height = Math.max(1, Math.round(rawH * clampRatio));

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new VellumError("RENDER_FAILED", "Failed to acquire 2D canvas context for XLSX sheet.");
  }
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";
  const cfMap = buildConditionalFillMap(sheet);

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(options.scale * dpr * clampRatio, options.scale * dpr * clampRatio);
  ctx.translate(-layout.width / 2, -layout.height / 2);

  drawHeaders(ctx, sheet, layout, fontStack, clampRatio < 1);
  drawGridCells(ctx, sheet, layout, fontStack, cfMap);
  drawSheetCharts(ctx, sheet, layout);
  ctx.restore();
}
