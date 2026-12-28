import type { XlsxCell } from "../xlsx-types.js";

/** A boolean cell that Excel shows as a checkbox (#2756). */
export type XlsxCheckboxCell = XlsxCell & { checkbox?: true };

/** Draws the box in place of TRUE or FALSE; returns whether the cell is a checkbox. */
export function drawXlsxCheckbox(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCheckboxCell,
  rect: { x: number; y: number; w: number; h: number },
  color: string,
): boolean {
  if (!cell.checkbox) return false;
  const size = Math.max(4, Math.min(13, rect.h - 6, rect.w - 6));
  const slack = rect.w - size;
  const inset = Math.min(8, slack / 2);
  const x =
    rect.x + (cell.align === "left" ? inset : cell.align === "right" ? slack - inset : slack / 2);
  const y = rect.y + (rect.h - size) / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(x, y, size, size);
  if (cell.value === "TRUE") {
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + size * 0.2, y + size * 0.55);
    ctx.lineTo(x + size * 0.42, y + size * 0.76);
    ctx.lineTo(x + size * 0.82, y + size * 0.28);
    ctx.stroke();
  }
  ctx.restore();
  return true;
}
