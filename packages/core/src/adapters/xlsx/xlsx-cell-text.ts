import { expandCenter } from "./xlsx-alignment.js";
import type { XlsxCellDrawGrid } from "./xlsx-cell-draw.js";
import type { computeXlsxOverflowWidth } from "./xlsx-overlays.js";
import {
  isXlsxTextCell,
  layoutXlsxCellText,
  resolveCellTextAlign,
  wrapsXlsxText,
} from "./xlsx-text-layout.js";
import type { XlsxTextBox, XlsxTextLayout, XlsxTextMeasure } from "./xlsx-text-pieces.js";
import type { XlsxCell, XlsxMergeRange, XlsxSheet } from "./xlsx-types.js";

export interface XlsxCellTextEnv {
  sheet: XlsxSheet;
  layout: XlsxCellDrawGrid;
  defaultColW: number;
  overflowFn: typeof computeXlsxOverflowWidth;
  measure: XlsxTextMeasure;
  fontStack: string;
}

/** A formula occupies its cell even when it returns an empty string (#2937). */
function isOccupied(cell: XlsxCell | undefined): boolean {
  return Boolean(cell?.value) || cell?.formula !== undefined;
}

/** Width of the cells free of content from this one on, going `step` columns at a time. */
function freeRoom({ sheet, layout, defaultColW }: XlsxCellTextEnv, at: XlsxCell, step: 1 | -1) {
  let room = 0;
  for (let c = at.col + step; c >= 0 && c < layout.colWidths.length; c += step) {
    const key = `${at.row}:${c}`;
    if (layout.hiddenCells.has(key) || layout.mergeByOrigin.has(key)) break;
    if (isOccupied(sheet.cells.get(key))) break;
    room += layout.colWidths[c] ?? defaultColW;
  }
  return room;
}

/** Room in the empty cells after this one, and in the blank page past the last column (#2553). */
function roomAfter(env: XlsxCellTextEnv, at: XlsxCell) {
  const { sheet, layout, defaultColW, overflowFn } = env;
  const { colXs, colWidths, width, truncatedCols } = layout;
  const own = colWidths[at.col] ?? defaultColW;
  const overflow = overflowFn(sheet, layout as never, at.row, at.col, own, defaultColW) - own;
  const room = Math.min(overflow, freeRoom(env, at, 1));
  const lastX = colXs?.at(-1);
  const x = colXs?.[at.col];
  if (lastX === undefined || x === undefined || width === undefined || truncatedCols) return room;
  if (sheet.rightToLeft) return x - room <= lastX + 0.01 ? x : room;
  const gridEnd = lastX + (colWidths.at(-1) ?? 0);
  return x + own + room >= gridEnd - 0.01 ? width - x - own : room;
}

/** Room in the empty cells before this one; the row header ends it (#2561). */
function roomBefore(env: XlsxCellTextEnv, at: XlsxCell): number {
  return freeRoom(env, at, -1);
}

/** Horizontal room of a cell's text. Only unwrapped, upright text spills over its neighbours. */
function textExtent(
  env: XlsxCellTextEnv,
  cell: XlsxCell,
  rect: XlsxTextBox,
  merge: XlsxMergeRange | undefined,
): { x: number; w: number } {
  const stays =
    merge ||
    cell.specialAlign ||
    cell.textRotation ||
    cell.shrinkToFit ||
    wrapsXlsxText(cell) ||
    !isXlsxTextCell(cell);
  if (stays) return { x: rect.x, w: rect.w };
  const align = resolveCellTextAlign(cell);
  const [leftward, rightward] = env.sheet.rightToLeft
    ? [roomAfter, roomBefore]
    : [roomBefore, roomAfter];
  const left = align === "left" ? 0 : leftward(env, cell);
  const right = align === "right" ? 0 : rightward(env, cell);
  return { x: rect.x - left, w: left + rect.w + right };
}

/** Lays out a cell's text in the sheet, for drawing as well as for search highlights. */
export function layoutXlsxSheetCell(
  env: XlsxCellTextEnv,
  cell: XlsxCell,
  cellRect: XlsxTextBox,
  merge: XlsxMergeRange | undefined,
): XlsxTextLayout {
  const rect = { ...cellRect };
  if (!merge && cell.specialAlign === "centerContinuous")
    expandCenter(rect, env.sheet, env.layout, cell.row, cell.col);
  const extent = textExtent(env, cell, rect, merge);
  return layoutXlsxCellText(cell, rect, extent, env.measure, env.fontStack);
}
