import type { XlsxCell, XlsxSheet } from "../xlsx-types.js";

/** A cell whose text never makes its row taller. */
export type XlsxRowFitCell = XlsxCell & { noRowFit?: true };

/**
 * Marks the cells Excel leaves out when it fits rows: those in rows whose height was set by hand,
 * whose text is cut off (#2849), and merged cells, whose text is not held by one column (#2924).
 */
export function exemptFromRowFit(sheet: XlsxSheet, customRows: ReadonlySet<number>): void {
  const merged = new Set(sheet.merges.map((m) => `${m.startRow}:${m.startCol}`));
  if (customRows.size === 0 && merged.size === 0) return;
  for (const cell of sheet.cells.values() as Iterable<XlsxRowFitCell>)
    if (customRows.has(cell.row) || merged.has(`${cell.row}:${cell.col}`)) cell.noRowFit = true;
}
