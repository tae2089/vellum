import type { LayoutCell, LayoutClip } from "../docx-layout-types.js";

/** Draws a cell's text, cut off at the box when the row has an exact height (#2846). */
export function drawCellLines(
  ctx: CanvasRenderingContext2D,
  cell: LayoutCell,
  draw: () => void,
): void {
  drawClipped(ctx, cell.clipContent ? cell : undefined, draw);
}

/** Paints only inside `clip`; without one, as it is. */
export function drawClipped(
  ctx: CanvasRenderingContext2D,
  clip: LayoutClip | undefined,
  draw: () => void,
): void {
  if (!clip) {
    draw();
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  draw();
  ctx.restore();
}
