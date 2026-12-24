import type { RenderOptions, TextSpan } from "../../types.js";
import { colIndexToLetters } from "./xlsx-parser.js";
import type { XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";

const ROW_HEADER_W = 42;
const COL_HEADER_H = 26;
const BANNER_H = 34;
const ROW_H = 26;
const DEFAULT_COL_W = 104;

export interface XlsxGridLayout {
  width: number;
  height: number;
  colXs: number[];
  colWidths: number[];
  rowYs: number[];
  mergeByOrigin: Map<string, XlsxMergeRange>;
  hiddenCells: Set<string>;
}

export function computeXlsxGridLayout(sheet: XlsxSheet): XlsxGridLayout {
  const colCount = Math.max(1, sheet.cols);
  const rowCount = Math.max(1, sheet.rows);
  const colWidths: number[] = [];
  const colXs: number[] = [];
  let cursorX = ROW_HEADER_W;
  for (let c = 0; c < colCount; c++) {
    const w = sheet.colWidths.get(c) ?? DEFAULT_COL_W;
    colXs.push(cursorX);
    colWidths.push(w);
    cursorX += w;
  }

  const rowYs: number[] = [];
  let cursorY = BANNER_H + COL_HEADER_H;
  for (let r = 0; r < rowCount; r++) {
    rowYs.push(cursorY);
    cursorY += ROW_H;
  }

  const mergeByOrigin = new Map<string, XlsxMergeRange>();
  const hiddenCells = new Set<string>();
  for (const m of sheet.merges) {
    mergeByOrigin.set(`${m.startRow}:${m.startCol}`, m);
    for (let r = m.startRow; r <= m.endRow; r++) {
      for (let c = m.startCol; c <= m.endCol; c++) {
        if (r !== m.startRow || c !== m.startCol) hiddenCells.add(`${r}:${c}`);
      }
    }
  }

  return {
    width: Math.max(842, cursorX + 16),
    height: Math.max(595, cursorY + 24),
    colXs,
    colWidths,
    rowYs,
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
  const x = layout.colXs[col] ?? ROW_HEADER_W;
  const y = layout.rowYs[row] ?? BANNER_H + COL_HEADER_H;
  if (!merge) return { x, y, w: layout.colWidths[col] ?? DEFAULT_COL_W, h: ROW_H };
  let w = 0;
  for (let c = merge.startCol; c <= merge.endCol; c++) w += layout.colWidths[c] ?? DEFAULT_COL_W;
  const h = (merge.endRow - merge.startRow + 1) * ROW_H;
  return { x, y, w, h };
}

export function buildXlsxPageSpans(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = sheet.name;
  const sorted = [...sheet.cells.values()].sort((a, b) => a.row - b.row || a.col - b.col);

  for (const cell of sorted) {
    if (!cell.value || layout.hiddenCells.has(`${cell.row}:${cell.col}`)) continue;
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
): void {
  ctx.fillStyle = "#eff6ff";
  ctx.fillRect(0, 0, layout.width, BANNER_H);
  ctx.fillStyle = "#1e3a8a";
  ctx.font = `700 14px ${fontStack}`;
  ctx.textBaseline = "middle";
  ctx.fillText(sheet.name, 14, BANNER_H / 2);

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
    ctx.strokeRect(0, y, ROW_HEADER_W, ROW_H);
    ctx.fillText(String(r + 1), ROW_HEADER_W / 2, y + ROW_H / 2);
  }
  ctx.textAlign = "left";
}

function drawSingleGridCell(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  r: number,
  c: number,
  fontStack: string,
): void {
  const key = `${r}:${c}`;
  if (layout.hiddenCells.has(key)) return;
  const rect = cellRect(layout, r, c, layout.mergeByOrigin.get(key));
  const cell = sheet.cells.get(key);
  if (cell?.fill) {
    ctx.fillStyle = cell.fill;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  if (!cell?.value) return;
  ctx.fillStyle = "#0f172a";
  ctx.font = `${cell.bold ? "700" : "400"} 12px ${fontStack}`;
  const align = cell.align ?? (cell.rawType === "n" ? "right" : "left");
  ctx.textAlign = align;
  let tx = rect.x + 8;
  if (align === "center") tx = rect.x + rect.w / 2;
  else if (align === "right") tx = rect.x + rect.w - 8;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
  ctx.clip();
  ctx.fillText(cell.value, tx, rect.y + rect.h / 2);
  ctx.restore();
}

function drawGridCells(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
): void {
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 0.75;
  for (let r = 0; r < layout.rowYs.length; r++) {
    for (let c = 0; c < layout.colWidths.length; c++) {
      drawSingleGridCell(ctx, sheet, layout, r, c, fontStack);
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
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.max(1, Math.round(cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(cssHeight * dpr));

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(options.scale * dpr, options.scale * dpr);
  ctx.translate(-layout.width / 2, -layout.height / 2);

  drawHeaders(ctx, sheet, layout, fontStack);
  drawGridCells(ctx, sheet, layout, fontStack);
  ctx.restore();
}
