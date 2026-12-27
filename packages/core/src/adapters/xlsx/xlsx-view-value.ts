import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

// Use the same display value for painting, measuring and indexing. Preserve
// original cached values for conditional formatting and workbook summaries.
export function visibleCell(
  sheet: Pick<XlsxSheet, "showZeros" | "showFormulas">,
  cell: XlsxCell,
): XlsxCell {
  if (sheet.showFormulas && cell.formula) {
    const value = cell.formula.startsWith("=") ? cell.formula : `=${cell.formula}`;
    return { ...cell, rawType: "str", value, runs: undefined };
  }
  if (sheet.showZeros === false && cell.rawType === "n" && cell.rawNumericValue === 0)
    return { ...cell, value: "" };
  return cell;
}
