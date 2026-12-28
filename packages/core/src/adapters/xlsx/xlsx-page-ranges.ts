import type { XlsxSheet } from "./xlsx-types.js";

/** Blank pages kept in a row; a longer blank stretch is left out altogether. */
const MAX_BLANK_RUN = 10;

function closeShortGaps(pages: readonly number[]): number[] {
  const kept: number[] = [];
  for (const page of pages) {
    const from = (kept.at(-1) ?? -1) + 1;
    if (page - from <= MAX_BLANK_RUN)
      for (let blank = from; blank < page; blank++) kept.push(blank);
    kept.push(page);
  }
  return kept;
}

/**
 * Pages a sheet without print settings, leaving out long blank stretches: one value in the last
 * row would otherwise need more blank pages than a workbook may have (#2701).
 */
export function computeFilledPageRanges(
  sheet: XlsxSheet,
  rowsPerPage: number,
): Array<[number, number]> {
  const rows = Math.max(1, sheet.rows);
  const filled = new Set<number>([0]);
  const mark = (fromRow: number, toRow: number) => {
    const last = Math.floor(Math.min(toRow, rows - 1) / rowsPerPage);
    for (let page = Math.floor(fromRow / rowsPerPage); page <= last; page++) filled.add(page);
  };
  for (const cell of sheet.cells.values()) mark(cell.row, cell.row);
  for (const cell of sheet.linkOnlyCells ?? []) mark(cell.row, cell.row);
  for (const merge of sheet.merges) mark(merge.startRow, merge.endRow);
  for (const line of sheet.sparklines ?? []) mark(line.row, line.row);
  for (const drawn of [sheet.charts, sheet.images, sheet.shapes, sheet.controls]) {
    for (const { fromRow, toRow } of drawn ?? []) mark(fromRow, toRow);
  }
  return closeShortGaps([...filled].sort((a, b) => a - b)).map((page) => [
    page * rowsPerPage,
    Math.min(rows, (page + 1) * rowsPerPage),
  ]);
}
