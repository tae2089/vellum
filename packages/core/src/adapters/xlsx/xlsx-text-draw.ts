import { readsRightToLeft } from "./xlsx-cell/reading-order.js";
import { scriptRunShift } from "./xlsx-cell/script-run.js";
import { resolveContrastingTextColor } from "./xlsx-overlays.js";
import type {
  XlsxTextLayout,
  XlsxTextLine,
  XlsxTextMeasure,
  XlsxTextPiece,
} from "./xlsx-text-pieces.js";
import type { XlsxCell } from "./xlsx-types.js";
import { drawUnderline } from "./xlsx-underline.js";

/** Measures with the canvas that will draw the text. */
export function canvasTextMeasure(ctx: CanvasRenderingContext2D): XlsxTextMeasure {
  return (text, { font, size }) => {
    if (typeof ctx.measureText !== "function") return text.length * size * 0.6;
    ctx.font = font;
    return ctx.measureText(text).width;
  };
}

function drawPieceDecoration(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  piece: XlsxTextPiece,
  y: number,
  w: number,
  color: string,
): void {
  const { run, size } = piece.segment;
  const underline = run?.underline ?? cell.underline;
  const strike = run?.strike ?? cell.strike;
  if (!underline && !strike) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.75, size / 15);
  if (underline) drawUnderline(ctx, piece.x, y + size * 0.48, w, underline);
  if (strike) {
    ctx.beginPath();
    ctx.moveTo(piece.x, y);
    ctx.lineTo(piece.x + w, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTextLine(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  { y, pieces }: XlsxTextLine,
  align: XlsxTextLayout["align"],
  baseColor: string,
  bgColor: string | undefined,
): void {
  const anchor = align === "center" ? 0.5 : align === "right" ? 1 : 0;
  pieces.forEach((piece, i) => {
    const own = piece.segment.run?.color;
    const color = own ? resolveContrastingTextColor(own, bgColor) : baseColor;
    ctx.font = piece.segment.font;
    ctx.fillStyle = color;
    const baseline = y + scriptRunShift(piece.segment);
    ctx.fillText(piece.text, piece.x + piece.w * anchor, baseline);
    // A line under spread-out text runs on through the gaps.
    const next = pieces[i + 1];
    const w = next?.segment === piece.segment ? next.x - piece.x : piece.w;
    drawPieceDecoration(ctx, cell, piece, baseline, w, color);
  });
}

/** Draws laid-out cell text clipped to the room it was given (#670, #1460, #1594). */
export function drawXlsxTextLayout(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  layout: XlsxTextLayout,
  color: string,
  bgColor: string | undefined,
): void {
  const { clip, spin, align } = layout;
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.w, clip.h);
  ctx.clip();
  if (spin) {
    ctx.translate(spin.x, spin.y);
    ctx.rotate(spin.angle);
  }
  ctx.textAlign = align;
  if (readsRightToLeft(cell)) ctx.direction = "rtl";
  for (const line of layout.lines) drawTextLine(ctx, cell, line, align, color, bgColor);
  ctx.restore();
}
