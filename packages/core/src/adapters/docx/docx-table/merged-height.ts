import type { PendingCell, PendingRow } from "../docx-table-emit.js";

/** Rows after `r` that continue the merge starting in grid column `colStart`. */
function mergeEnd(rows: readonly PendingRow[], r: number, colStart: number): number {
  let end = r;
  while (rows[end + 1]?.cells.some((c) => c.colStart === colStart && c.vMerge === "continue"))
    end++;
  return end;
}

/** Sizes a restart row by its other cells; without any, it keeps its height. */
function fitOtherCells(
  row: PendingRow | undefined,
  restarts: ReadonlySet<PendingCell>,
  ownHeights: (cell: PendingCell) => number,
): void {
  if (!row) return;
  const own = row.cells.filter((c) => !restarts.has(c)).map(ownHeights);
  const content = Math.max(row.minHeight ?? 0, ...own);
  if (content > 0) row.rowHeight = content + (row.gap ?? 0);
}

/** Height of the rows the merged cell's text reaches into; a page may end after them (#4536). */
function textRowsHeight(block: readonly PendingRow[], text: number): number {
  let height = 0;
  for (const row of block) {
    height += row.rowHeight;
    if (height >= text) break;
  }
  return height;
}

/**
 * Row heights of vertically merged cells (#2853): the restart cell's content may
 * use every merged row, so it only makes the last one taller, by what is missing.
 * Text whose rows are taller than a page keeps the old layout, where the first row holds it all.
 */
export function spreadMergedHeights(
  rows: PendingRow[],
  ownHeights: (cell: PendingCell) => number,
  fixed: (r: number) => boolean,
  pageHeight: number,
): void {
  const merges = rows.flatMap((row, r) =>
    row.cells
      .filter((c) => c.vMerge === "restart")
      .map((cell) => ({ cell, r, end: mergeEnd(rows, r, cell.colStart) }))
      .filter((merge) => merge.end > r),
  );
  for (const r of new Set(merges.map((merge) => merge.r))) {
    const restarts = new Set(merges.filter((m) => m.r === r).map((m) => m.cell));
    if (!fixed(r)) fitOtherCells(rows[r], restarts, ownHeights);
  }
  // Inner merges first, so that an enclosing one counts their extra height.
  for (const { cell, r, end } of [...merges].sort((a, b) => a.end - b.end)) {
    const block = rows.slice(r, end + 1);
    const total = block.reduce((sum, row) => sum + row.rowHeight, 0);
    const missing = cell.height + (rows[r]?.gap ?? 0) - total;
    const last = rows[end];
    if (missing > 0 && last && !fixed(end)) last.rowHeight += missing;
    const first = rows[r];
    const height = textRowsHeight(block, cell.height + (first?.gap ?? 0));
    if (first && height <= pageHeight) first.keepHeight = Math.max(first.keepHeight ?? 0, height);
    else if (first) first.rowHeight = Math.max(first.rowHeight, cell.height + (first.gap ?? 0));
  }
}
