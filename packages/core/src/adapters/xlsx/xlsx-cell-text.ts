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

/** Horizontal room of a cell's text. Only unwrapped, upright text spills over its neighbours. */
function textExtent(
  env: XlsxCellTextEnv,
  cell: XlsxCell,
  rect: XlsxTextBox,
  merge: XlsxMergeRange | undefined,
): { x: number; w: number } {
  const stays =
    merge || cell.specialAlign || cell.textRotation || wrapsXlsxText(cell) || !isXlsxTextCell(cell);
  if (stays) return { x: rect.x, w: rect.w };
  if (resolveCellTextAlign(cell) !== "left") return { x: rect.x, w: rect.w };
  const { sheet, layout, defaultColW, overflowFn } = env;
  const w = overflowFn(sheet, layout as never, cell.row, cell.col, rect.w, defaultColW);
  return { x: rect.x, w };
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
