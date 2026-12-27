import { expandCenter, paintAligned, resolveCellTextX } from "./xlsx-alignment.js";
import {
  computeEffectiveTextFont,
  computeVertStartY,
  drawBorderSideSegment,
  drawDiagonalBorders,
  drawRotatedXlsxText,
  drawXlsxCommentIndicator,
  fillXlsxCellBackground,
} from "./xlsx-cell-style-draw.js";
import { conditionalCell } from "./xlsx-cf-style.js";
import { resolveXlsxBandStyle } from "./xlsx-cols.js";
import {
  type computeXlsxOverflowWidth,
  resolveContrastingTextColor,
  type XlsxConditionalStyle,
} from "./xlsx-overlays.js";
import { drawRichXlsxCellRuns } from "./xlsx-rich-text.js";
import type { XlsxCell, XlsxCellBorders, XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";
import { drawUnderline } from "./xlsx-underline.js";
import { visibleCell } from "./xlsx-view-value.js";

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

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function estimateXlsxTextWidth(text: string, fontSize: number, bold: boolean): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 32;
    if (isCjkCodePoint(code)) width += fontSize * 1.0;
    else if (ch === " ") width += fontSize * 0.32;
    else width += fontSize * 0.6;
  }
  return bold ? width * 1.06 : width;
}

function breakOversizedXlsxWord(
  word: string,
  availW: number,
  fontSize: number,
  bold: boolean,
  out: string[],
): string {
  let cur = "";
  for (const ch of Array.from(word)) {
    const cand = cur + ch;
    if (cur && estimateXlsxTextWidth(cand, fontSize, bold) > availW) {
      out.push(cur);
      cur = ch;
    } else {
      cur = cand;
    }
  }
  return cur;
}

function wrapXlsxParagraph(
  para: string,
  availW: number,
  fontSize: number,
  bold: boolean,
  out: string[],
): void {
  if (!para) {
    out.push("");
    return;
  }
  let cur = "";
  for (const token of para.match(/\S+|\s+/g) ?? [para]) {
    const isSpace = /^\s+$/.test(token);
    if (!cur && isSpace) continue;
    const cand = cur + token;
    if (estimateXlsxTextWidth(cand, fontSize, bold) <= availW) {
      cur = cand;
      continue;
    }
    if (cur) {
      out.push(cur.trimEnd());
      cur = "";
    }
    if (isSpace) continue;
    cur =
      estimateXlsxTextWidth(token, fontSize, bold) <= availW
        ? token
        : breakOversizedXlsxWord(token, availW, fontSize, bold, out);
  }
  out.push(cur.trimEnd());
}

/**
 * Wraps cell text into lines respecting explicit `\n`, word boundaries, and
 * CJK character widths (breaking unspaced Hangul/Han runs cleanly) (#670, #724).
 */
export function wrapXlsxCellLines(
  text: string,
  maxWidth: number,
  fontSize: number,
  wrapText: boolean,
  bold = false,
): string[] {
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  if (!wrapText) return paragraphs;
  const availW = Math.max(12, maxWidth - 12);
  const out: string[] = [];
  for (const para of paragraphs) wrapXlsxParagraph(para, availW, fontSize, bold, out);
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
    drawUnderline(ctx, startX, ly + fontSize * 0.48, textW, cell.underline);
  }
  if (cell.strike) {
    ctx.beginPath();
    ctx.moveTo(startX, ly);
    ctx.lineTo(startX + textW, ly);
    ctx.stroke();
  }
  ctx.restore();
}

function formatNumericOverflowHashes(
  ctx: CanvasRenderingContext2D,
  text: string,
  cellW: number,
  fontSize: number,
): string {
  const availW = Math.max(0, cellW - 8);
  const measure = (s: string) =>
    typeof ctx.measureText === "function" ? ctx.measureText(s).width : s.length * fontSize * 0.6;
  if (measure(text) <= availW) return text;
  const hashW = Math.max(1, measure("#"));
  return "#".repeat(Math.max(1, Math.floor(availW / hashW)));
}

function resolveCellTextAlign(cell: XlsxCell): "left" | "center" | "right" {
  if (cell.align) return cell.align;
  if (cell.rawType === "n" || cell.rawType === "d") return "right";
  if (cell.rawType === "b" || cell.rawType === "e") return "center";
  return "left";
}

/** Draws styled (bold/italic/underline/strike) multi-line text inside a clipped XLSX cell rect (#670, #1460). */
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
  const indentPx = (cell.indent ?? 0) * 8;
  const tx = resolveCellTextX(rect, align, indentPx);
  ctx.fillStyle = color;
  ctx.font = `${cell.italic ? "italic " : ""}${bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
  const isNumericOrDate = cell.rawType === "n" || cell.rawType === "d";
  const displayValue =
    isNumericOrDate && !cell.wrapText && !cell.shrinkToFit
      ? formatNumericOverflowHashes(ctx, cell.value, rect.w, fontSize)
      : cell.value;
  const eff = computeEffectiveTextFont(
    ctx,
    cell,
    displayValue,
    fontSize,
    Math.max(8, rect.w - 10 - indentPx),
    bold,
    fontStack,
  );
  if (
    drawRotatedXlsxText(
      ctx,
      displayValue,
      rect,
      eff.fontSize,
      color,
      eff.font,
      cell.textRotation ?? 0,
    )
  ) {
    return;
  }
  const lines = wrapXlsxCellLines(
    displayValue,
    Math.max(12, clipW - indentPx),
    eff.fontSize,
    Boolean(cell.wrapText),
    bold,
  );
  const lineH = Math.ceil(eff.fontSize * 1.32);
  const startY = computeVertStartY(rect, lines.length, lineH, cell.vertAlign) + eff.yOffset;
  ctx.textAlign = align;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, Math.max(1, clipW - 2), Math.max(1, rect.h - 2));
  ctx.clip();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const ly = startY + i * lineH;
    const width = paintAligned(
      ctx,
      cell.specialAlign,
      [{ text: line, font: ctx.font }],
      tx,
      rect.w - 16 - indentPx,
      (text, x) => ctx.fillText(text, x, ly),
    );
    if (cell.underline || cell.strike) {
      const tw =
        width ??
        (typeof ctx.measureText === "function"
          ? ctx.measureText(line).width
          : line.length * eff.fontSize * 0.55);
      drawLineDecoration(ctx, cell, tx, ly, tw, align, eff.fontSize, color);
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
  const cell = sheet.cells.get(key);
  const band = resolveXlsxBandStyle(sheet, r, c);
  const bg = cf?.bgColor ?? cell?.fill ?? band?.fill;
  const grad = cf?.bgColor ? undefined : (cell?.gradientFill ?? band?.gradientFill);
  fillXlsxCellBackground(ctx, rect, bg, grad);
  if (cf?.dataBar && cf.dataBar.ratio > 0) {
    ctx.fillStyle = cf.dataBar.color;
    ctx.fillRect(rect.x + 2, rect.y + 3, (rect.w - 4) * cf.dataBar.ratio, Math.max(4, rect.h - 6));
  }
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
  const band = resolveXlsxBandStyle(sheet, r, c);
  if (!cell && !band?.borders && !cf?.borders) return;
  const merge = layout.mergeByOrigin.get(key);
  const rect = getRect(r, c, merge);
  if (rect.w <= 0 || rect.h <= 0) return;
  const base = cell?.borders ?? band?.borders;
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
