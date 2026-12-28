import type { LayoutCell, LayoutLine } from "../docx-layout-types.js";
import {
  buildLayoutCell,
  emitCellMedia,
  type PendingCell,
  type PendingRow,
  pushWithNested,
  type TableLayoutCallbacks,
} from "../docx-table-emit.js";

interface RowSlice {
  lines: LayoutLine[];
  /** How far up the cell's lines move on this page. */
  shift: number;
  /** Where on the page the cell's content stops. */
  limit: number;
}

function emitSplitRowSlice(
  row: PendingRow,
  slices: RowSlice[],
  y: number,
  colShift: number,
  sliceH: number,
  first: boolean,
  offsets: number[],
  cb: TableLayoutCallbacks,
): void {
  for (let i = 0; i < row.cells.length; i++) {
    const c = row.cells[i];
    const slice = slices[i];
    if (!c || !slice || c.vMerge === "continue") continue;
    // Nested boxes of other pages would show up empty here.
    const nested = c.nested?.filter(
      (n) => n.y - slice.shift > -0.01 && n.y - slice.shift < slice.limit,
    );
    pushWithNested(
      { ...c, nested },
      buildLayoutCell(c, y, sliceH, colShift, slice.lines),
      cb,
      (offsets[i] ?? 0) - slice.lines.length,
      slice.shift,
    );
    cb.recordLines(slice.lines);
    if (first && c.media.length > 0) emitCellMedia(c.media, y, colShift, cb);
  }
}

/** The page break, raised above any nested cell it would cut through (#2926). */
function breakAbove(c: PendingCell, shift: number, limit: number, firstBottom: number): number {
  let cut = limit;
  for (const cell of c.nested ?? []) {
    const top = cell.y - shift;
    if (top < cut && top + cell.height > limit && top >= firstBottom - cell.height) cut = top;
  }
  return cut > 0 ? cut : limit;
}

/** How far continued content moves up: a nested row starts at the top, text where it began. */
function continuedShift(c: PendingCell, next: LayoutLine): number {
  const holder = c.nested?.filter((cell) => cell.lines.includes(next)).at(-1);
  return holder ? holder.y : next.y - (c.lines[0]?.y ?? 0);
}

/** The lines of one cell that fit below `y`; continued text restarts at the cell's top (#2736). */
function sliceCell(
  c: PendingCell,
  from: number,
  y: number,
  colShift: number,
  pageLimit: number,
): RowSlice {
  const lines: LayoutLine[] = [];
  const next = c.lines[from];
  const shift = from > 0 && next ? continuedShift(c, next) : 0;
  const firstBottom = next ? next.y - shift + next.height : 0;
  const limit = breakAbove(c, shift, pageLimit, firstBottom);
  if (c.vMerge === "continue") return { lines, shift, limit };
  for (let idx = from; idx < c.lines.length; idx++) {
    const line = c.lines[idx];
    if (!line || (line.y - shift + line.height > limit && lines.length > 0)) break;
    lines.push({ ...line, x: line.x + colShift, y: y + line.y - shift });
  }
  return { lines, shift, limit };
}

export function emitSplitRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  cellPad: number,
  activeVMerge: Map<number, LayoutCell>,
  onPageBreak?: () => void,
): void {
  activeVMerge.clear();
  const offsets = row.cells.map(() => 0);
  const hasMore = (): boolean =>
    row.cells.some((c, i) => c.vMerge !== "continue" && (offsets[i] ?? 0) < c.lines.length);
  const breakPage = () => (onPageBreak ? onPageBreak() : cb.newPage());

  for (let first = true; hasMore(); first = false) {
    if (cb.getY() + 22 > cb.bottomLimit && cb.getY() > cb.marginTop) breakPage();
    const y = cb.getY();
    const availH = Math.max(22, cb.bottomLimit - y);
    const colShift = (cb.getStartX?.() ?? cb.startX) - cb.startX;
    let maxBottom = 0;
    const slices = row.cells.map((c, i) => {
      const slice = sliceCell(c, offsets[i] ?? 0, y, colShift, availH - cellPad);
      offsets[i] = (offsets[i] ?? 0) + slice.lines.length;
      for (const line of slice.lines) maxBottom = Math.max(maxBottom, line.y - y + line.height);
      return slice;
    });
    const more = hasMore();
    const sliceH = more ? availH : Math.max(22, maxBottom + cellPad);
    emitSplitRowSlice(row, slices, y, colShift, sliceH, first, offsets, cb);
    cb.setY(y + sliceH);
    if (more) breakPage();
  }
}
