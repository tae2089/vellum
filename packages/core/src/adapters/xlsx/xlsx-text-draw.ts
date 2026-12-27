import { paintAligned, resolveCellTextX } from "./xlsx-alignment.js";
import {
  computeEffectiveTextFont,
  computeVertStartY,
  drawRotatedXlsxText,
} from "./xlsx-cell-style-draw.js";
import { wrapXlsxCellLines } from "./xlsx-text-wrap.js";
import type { XlsxCell } from "./xlsx-types.js";
import { drawUnderline } from "./xlsx-underline.js";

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

export function resolveCellTextAlign(cell: XlsxCell): "left" | "center" | "right" {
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
