import { isVisibleBorderSide } from "../docx-table-borders.js";
import type { DocxTable, DocxTableCell } from "../docx-types.js";

/** `w:hideMark`: an empty last paragraph does not add to the height of its cell (#3722). */
export function hidesMark(cell: DocxTableCell): boolean {
  const last = cell.paragraphs.at(-1);
  return Boolean(cell.hideMark && last && !last.runs.length && !last.listMarker);
}

type Edge = "top" | "bottom";

function thickest(row: readonly DocxTableCell[] | undefined, edge: Edge): number {
  return (row ?? []).reduce((size, cell) => {
    const side = cell.borders?.[edge];
    return isVisibleBorderSide(side) ? Math.max(size, side?.sizePt ?? 0) : size;
  }, 0);
}

/** The lines above a row, and below the last one, which Word adds to its height. */
function rowEdges(table: DocxTable, row: number): number {
  const above = Math.max(thickest(table.rows[row], "top"), thickest(table.rows[row - 1], "bottom"));
  const below = row === table.rows.length - 1 ? thickest(table.rows[row], "bottom") : 0;
  return above + below;
}

function verticalMargin(row: readonly DocxTableCell[] | undefined, edge: Edge): number {
  return Math.max(0, ...(row ?? []).map((cell) => cell.margins?.[edge] ?? 0));
}

const EMPTY_ROW_HEIGHT_PT = 16;

/** The height of a row: its content or stated height, and the lines round it. */
export function fullRowHeight(
  table: DocxTable,
  row: number,
  laid: ReadonlyArray<{ height: number }>,
): number {
  const { rule, heightPt: stated = 0 } = table.rowHeights?.[row] ?? {};
  if (rule === "exact" && stated > 0) return stated + verticalMargin(table.rows[row], "top");
  const content = Math.max(0, ...laid.map((cell) => cell.height));
  const natural = content || (stated > 0 ? 0 : EMPTY_ROW_HEIGHT_PT);
  // The stated height is that of the text area; the cell margins come on top of it.
  const cells = table.rows[row];
  const margins = verticalMargin(cells, "top") + verticalMargin(cells, "bottom");
  const least = stated > 0 ? stated + margins : 0;
  return Math.max(natural, least) + rowEdges(table, row);
}
