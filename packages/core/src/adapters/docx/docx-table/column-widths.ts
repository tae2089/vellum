import type { DocxTable } from "../docx-types.js";

/** A grid narrower than this per column only holds placeholders. */
const PLACEHOLDER_PT = 15;

/** The preferred width of every column that some single-column cell states (`w:tcW`). */
function cellWidths(table: DocxTable, totalCols: number): number[] | undefined {
  const widths = new Array<number | undefined>(totalCols).fill(undefined);
  table.rows.forEach((row, r) => {
    let column = table.rowGridBefore?.[r] ?? 0;
    for (const cell of row) {
      if (cell.colSpan === 1) widths[column] ??= cell.widthPt;
      column += cell.colSpan;
    }
  });
  return widths.every((w): w is number => w !== undefined) ? widths : undefined;
}

/**
 * Column widths in points (#2732). Cell widths win over the grid, which some
 * producers fill with placeholders; without either, the columns share evenly.
 */
export function computeColumnWidths(
  table: DocxTable,
  totalCols: number,
  contentWidth: number,
): number[] {
  const available = contentWidth * (table.widthRatio ?? 1);
  const grid = table.colWidths.length === totalCols ? table.colWidths : undefined;
  const usableGrid = grid && grid.reduce((s, w) => s + w, 0) > totalCols * PLACEHOLDER_PT;
  const widths = cellWidths(table, totalCols) ?? (usableGrid ? grid : undefined);
  if (!widths) return Array.from({ length: totalCols }, () => available / totalCols);
  const sum = widths.reduce((s, w) => s + w, 0);
  const scale = sum > 0 && (table.widthRatio || sum > available) ? available / sum : 1;
  return widths.map((w) => w * scale);
}
