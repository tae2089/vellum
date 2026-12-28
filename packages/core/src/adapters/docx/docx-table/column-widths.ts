import type { DocxTable, DocxTableCell } from "../docx-types.js";

/** A grid narrower than this per column only holds placeholders. */
const PLACEHOLDER_PT = 15;

/** The preferred width of every column, as `read` takes it from its single-column cells. */
function preferred(
  table: DocxTable,
  totalCols: number,
  read: (cell: DocxTableCell) => number | undefined,
): number[] | undefined {
  const widths = new Array<number | undefined>(totalCols).fill(undefined);
  table.rows.forEach((row, r) => {
    let column = table.rowGridBefore?.[r] ?? 0;
    for (const cell of row) {
      if (cell.colSpan === 1) widths[column] ??= read(cell);
      column += cell.colSpan;
    }
  });
  return widths.every((w): w is number => w !== undefined) ? widths : undefined;
}

/**
 * The cell widths of the whole table (`w:tcW`): all as lengths, or all as shares (#3444).
 * A mix of the two says too little to override the grid.
 */
function cellWidths(table: DocxTable, totalCols: number, available: number): number[] | undefined {
  const shares = preferred(table, totalCols, (cell) => cell.widthShare);
  if (shares) return shares.map((share) => share * available);
  return preferred(table, totalCols, (cell) => cell.widthPt);
}

/**
 * Column widths in points (#2732). Cell widths win over the grid, which some
 * producers fill with placeholders; without either, the columns share evenly.
 */
export function computeColumnWidths(
  table: DocxTable,
  totalCols: number,
  contentWidth: number,
  overhang = 0,
): number[] {
  const available = contentWidth * (table.widthRatio ?? 1);
  const grid = table.colWidths.length === totalCols ? table.colWidths : undefined;
  const usableGrid = grid && grid.reduce((s, w) => s + w, 0) > totalCols * PLACEHOLDER_PT;
  const widths = cellWidths(table, totalCols, available) ?? (usableGrid ? grid : undefined);
  if (!widths) return Array.from({ length: totalCols }, () => available / totalCols);
  const sum = widths.reduce((s, w) => s + w, 0);
  // Word keeps stated widths past the margin (#3722); past the edge of the paper text would be lost.
  const fits = !table.widthRatio && sum <= available + overhang;
  const scale = sum > 0 && !(fits || (!table.widthRatio && sum <= available)) ? available / sum : 1;
  return widths.map((w) => w * scale);
}
