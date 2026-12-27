import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

/** The fast parser does not say whether a result was stored, but only a result gives a cell type `str`. */
function isBlankForLackOfResult(cell: XlsxCell): boolean {
  if (cell.formula === undefined || cell.value !== "") return false;
  return !(cell.hasCachedValue ?? cell.rawType === "str");
}

/**
 * Says how many formula cells look empty because the file holds no result for them (#2494, #2656).
 * Vellum does not calculate formulas, so it reports the gap instead of inventing a value.
 */
export function formulaResultWarnings(sheet: XlsxSheet): string[] {
  if (sheet.showFormulas) return [];
  let blank = 0;
  for (const cell of sheet.cells.values()) if (isBlankForLackOfResult(cell)) blank += 1;
  if (blank === 0) return [];
  return [
    `Sheet "${sheet.name}": ${blank} formula cell(s) have no saved result and are shown blank. Recalculate and save the file in a spreadsheet app to see them.`,
  ];
}
