import {
  type computeXlsxOverflowWidth,
  resolveContrastingTextColor,
  type XlsxConditionalStyle,
} from "./xlsx-overlays.js";
import type {
  XlsxBorderSide,
  XlsxCell,
  XlsxCellBorders,
  XlsxMergeRange,
  XlsxSheet,
} from "./xlsx-types.js";

function borderLineWidth(style: string): number {
  if (style === "thick") return 2.5;
  if (style === "medium" || style === "mediumdashed" || style === "double") return 1.75;
  return 1;
}

function drawBorderSegment(
  ctx: CanvasRenderingContext2D,
  side: XlsxBorderSide | undefined,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  if (!side) return;
  ctx.save();
  ctx.strokeStyle = side.color ?? "#0f172a";
  ctx.lineWidth = borderLineWidth(side.style);
  if (side.style.includes("dashed") && typeof ctx.setLineDash === "function") {
    ctx.setLineDash([4, 2]);
  } else if (side.style.includes("dotted") && typeof ctx.setLineDash === "function") {
    ctx.setLineDash([1.5, 2]);
  }
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

/** Draws explicit XLSX cell borders on top of default grid lines (#670). */
export function drawXlsxCellBorders(
  ctx: CanvasRenderingContext2D,
  borders: XlsxCellBorders | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (!borders) return;
  drawBorderSegment(ctx, borders.top, x, y, x + w, y);
  drawBorderSegment(ctx, borders.right, x + w, y, x + w, y + h);
  drawBorderSegment(ctx, borders.bottom, x, y + h, x + w, y + h);
  drawBorderSegment(ctx, borders.left, x, y, x, y + h);
}

/** Wraps cell text into lines respecting explicit `\n` and optional `wrapText` width (#670). */
export function wrapXlsxCellLines(
  text: string,
  maxWidth: number,
  fontSize: number,
  wrapText: boolean,
): string[] {
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  if (!wrapText) return paragraphs;
  const charW = Math.max(4, fontSize * 0.62);
  const maxChars = Math.max(4, Math.floor((maxWidth - 12) / charW));
  const out: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      out.push("");
      continue;
    }
    let cur = "";
    for (const word of para.split(" ")) {
      const candidate = cur ? `${cur} ${word}` : word;
      if (candidate.length <= maxChars || !cur) cur = candidate;
      else {
        out.push(cur);
        cur = word;
      }
    }
    if (cur) out.push(cur);
  }
  return out.length > 0 ? out : [text];
}

function drawLineDecoration(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  tx: number,
  ly: number,
  textW: number,
  align: "left" | "center" | "right",
  fontSize: number,
  color: string,
): void {
  if (!cell.underline && !cell.strike) return;
  const startX = align === "center" ? tx - textW / 2 : align === "right" ? tx - textW : tx;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.75, fontSize / 15);
  if (cell.underline) {
    const uy = ly + fontSize * 0.48;
    ctx.beginPath();
    ctx.moveTo(startX, uy);
    ctx.lineTo(startX + textW, uy);
    ctx.stroke();
  }
  if (cell.strike) {
    ctx.beginPath();
    ctx.moveTo(startX, ly);
    ctx.lineTo(startX + textW, ly);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draws styled (bold/italic/underline/strike) multi-line text inside a clipped XLSX cell rect (#670). */
export function drawStyledXlsxCellLines(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  rect: { x: number; y: number; w: number; h: number },
  clipW: number,
  align: "left" | "center" | "right",
  fontSize: number,
  color: string,
  fontStack: string,
  bold: boolean,
): void {
  const tx =
    align === "center" ? rect.x + rect.w / 2 : align === "right" ? rect.x + rect.w - 8 : rect.x + 8;
  const lines = wrapXlsxCellLines(cell.value, clipW, fontSize, Boolean(cell.wrapText));
  const lineH = Math.ceil(fontSize * 1.32);
  const startY = rect.y + Math.max(lineH / 2 + 2, (rect.h - lines.length * lineH) / 2 + lineH / 2);

  ctx.fillStyle = color;
  ctx.font = `${cell.italic ? "italic " : ""}${bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
  ctx.textAlign = align;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, Math.max(1, clipW - 2), Math.max(1, rect.h - 2));
  ctx.clip();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const ly = startY + i * lineH;
    ctx.fillText(line, tx, ly);
    if (cell.underline || cell.strike) {
      const tw =
        typeof ctx.measureText === "function"
          ? ctx.measureText(line).width
          : line.length * fontSize * 0.55;
      drawLineDecoration(ctx, cell, tx, ly, tw, align, fontSize, color);
    }
  }
  ctx.restore();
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
  const cell = sheet.cells.get(key);
  if (!cell) return;
  const merge = layout.mergeByOrigin.get(key);
  const rect = getRect(r, c, merge);
  if (rect.w <= 0 || rect.h <= 0) return;
  drawXlsxCellBorders(ctx, cell.borders, rect.x, rect.y, rect.w, rect.h);
  if (!cell.value) return;
  const cf = cfMap.get(key);
  const align = cell.align ?? (cell.rawType === "n" ? "right" : "left");
  const clipW =
    align === "left" && !merge && !cell.wrapText
      ? overflowFn(sheet, layout as never, r, c, rect.w, defaultColW)
      : rect.w;
  const color = resolveContrastingTextColor(cell.color ?? cf?.textColor, cell.fill ?? cf?.bgColor);
  drawStyledXlsxCellLines(
    ctx,
    cell,
    rect,
    clipW,
    align,
    cell.fontSize ?? 12,
    color,
    fontStack,
    Boolean(cell.bold || cf?.bold),
  );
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
  ctx.strokeStyle = "#e2e8f0";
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
