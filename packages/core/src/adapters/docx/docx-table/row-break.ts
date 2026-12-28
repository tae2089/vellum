import type { LayoutLine } from "../docx-layout-types.js";
import { linesToStart } from "../docx-para/widow-control.js";
import type { PendingRow } from "../docx-table-emit.js";
import type { DocxTable } from "../docx-types.js";

/** Whether Word may continue the row on the next page (#3722). */
export function rowMayBreak(table: DocxTable, row: number): boolean {
  return !table.rowSettings?.[row]?.cantSplit && table.rowHeights?.[row]?.rule !== "exact";
}

/** Where the lines end that a cell must show before its row may break. */
export function cellLead(lines: readonly LayoutLine[]): number {
  const [first] = lines;
  if (!first) return 0;
  const { count = 1, widowControl } = first.paragraphLine ?? {};
  const line = lines[Math.min(linesToStart(count, widowControl), lines.length) - 1] ?? first;
  return line.y + line.height;
}

/** Whether a row that does not fit fills up this page before it goes on. */
export function startsHere(row: PendingRow, room: number): boolean {
  const content = Math.max(0, ...row.cells.map((cell) => cell.height));
  if (row.whole || room <= 0 || row.rowHeight <= room || content <= room) return false;
  // The stated height has to fit before the row is broken.
  if ((row.minHeight ?? 0) > room) return false;
  return row.cells.every((cell) => cell.vMerge === "continue" || cellLead(cell.lines) <= room);
}
