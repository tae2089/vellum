import type { XlsxCell } from "../xlsx-types.js";

/** Vertical `distributed` and `justify` spread the lines over the cell's height (#2925). */
export type XlsxSpreadCell = XlsxCell & { vertSpread?: "justify" | "distributed" };

/**
 * Line middles of a vertically spread cell, or `undefined` when its ordinary alignment applies:
 * one justified line stays at the top, one distributed line goes to the middle.
 */
export function spreadLineYs(
  cell: XlsxSpreadCell,
  rect: { y: number; h: number },
  count: number,
  lineH: number,
): number[] | undefined {
  if (!cell.vertSpread || count < 2) return undefined;
  const first = rect.y + lineH / 2 + 2;
  const step = (rect.h - lineH - 4) / (count - 1);
  // Lines that do not fit are stacked from the top instead of overlapping.
  return Array.from({ length: count }, (_, i) => first + i * Math.max(lineH, step));
}

export function spreadVertAlign(cell: XlsxSpreadCell): XlsxCell["vertAlign"] {
  if (!cell.vertSpread) return cell.vertAlign;
  return cell.vertSpread === "distributed" ? "center" : "top";
}
