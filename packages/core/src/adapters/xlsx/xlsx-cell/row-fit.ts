import type { XlsxCell, XlsxSheet } from "../xlsx-types.js";

/** A cell whose text never makes its row taller. */
export type XlsxRowFitCell = XlsxCell & { noRowFit?: true };

/** Marks the cells of rows whose height was set by hand: Excel cuts their text off (#2849). */
export function exemptFromRowFit(sheet: XlsxSheet, customRows: ReadonlySet<number>): void {
  if (customRows.size === 0) return;
  for (const cell of sheet.cells.values() as Iterable<XlsxRowFitCell>)
    if (customRows.has(cell.row)) cell.noRowFit = true;
}
