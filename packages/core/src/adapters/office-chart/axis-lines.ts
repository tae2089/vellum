import type { PlotRect } from "../office-chart-axes.js";

/** Strokes the remaining chart axes without affecting scale or series geometry. */
export function drawAxisLines(
  ctx: CanvasRenderingContext2D,
  { x, y, w, h }: PlotRect,
  positions: {
    vertical: number | undefined;
    horizontal: number | undefined;
    secondary?: number | undefined;
  },
): void {
  if (
    positions.vertical === undefined &&
    positions.horizontal === undefined &&
    positions.secondary === undefined
  )
    return;
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (positions.vertical !== undefined) {
    ctx.moveTo(positions.vertical, y);
    ctx.lineTo(positions.vertical, y + h);
  }
  if (positions.horizontal !== undefined) {
    ctx.moveTo(x, positions.horizontal);
    ctx.lineTo(x + w, positions.horizontal);
  }
  if (positions.secondary !== undefined && positions.secondary !== positions.vertical) {
    ctx.moveTo(positions.secondary, y);
    ctx.lineTo(positions.secondary, y + h);
  }
  ctx.stroke();
}
