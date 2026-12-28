import { isVerticalTextDirection } from "../docx-table-borders.js";
import type { PendingCell, PendingRow } from "../docx-table-emit.js";

/** Below this share of a line box only empty leading would show. */
const VISIBLE_SHARE = 0.25;

function clipCell(cell: PendingCell, height: number): void {
  if (isVerticalTextDirection(cell.textDirection)) return;
  const overflows = cell.lines.some((line) => line.y + line.height > height + 0.01);
  cell.lines = cell.lines.filter((line) => line.y + line.height * VISIBLE_SHARE < height);
  cell.media = cell.media.filter((item) => item.relY < height);
  if (cell.nested) {
    cell.nested = cell.nested
      .filter((nested) => nested.y < height)
      .map((nested) => ({
        ...nested,
        height: Math.min(nested.height, height - nested.y),
        ...(overflows ? { clipContent: true } : {}),
      }));
  }
  // A line that crosses the edge stays, searchable, and is cut off when drawn.
  if (overflows) cell.clipContent = true;
}

/** The height a cell may draw in: its row, or every row it is merged over. */
function cellHeight(rows: readonly PendingRow[], r: number, cell: PendingCell): number {
  let height = rows[r]?.rowHeight ?? 0;
  if (cell.vMerge !== "restart") return height;
  for (let next = r + 1; next < rows.length; next++) {
    const row = rows[next];
    if (!row?.cells.some((c) => c.colStart === cell.colStart && c.vMerge === "continue")) break;
    height += row.rowHeight;
  }
  return height;
}

/** Cuts off what overflows a row of exact height instead of painting over the next (#2846). */
export function clipExactRows(rows: PendingRow[], exact: (r: number) => boolean): void {
  rows.forEach((row, r) => {
    if (!exact(r)) return;
    for (const cell of row.cells) clipCell(cell, cellHeight(rows, r, cell) - (row.gap ?? 0));
  });
}
