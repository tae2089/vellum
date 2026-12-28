import type { LayoutCell } from "../docx-layout-types.js";

/** Draws a cell's text, cut off at the box when the row has an exact height (#2846). */
export function drawCellLines(
  ctx: CanvasRenderingContext2D,
  cell: LayoutCell,
  draw: () => void,
): void {
  if (!cell.clipContent) {
    draw();
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(cell.x, cell.y, cell.width, cell.height);
  ctx.clip();
  draw();
  ctx.restore();
}
