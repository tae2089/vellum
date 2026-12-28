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
  /** Row position of the first line shown on this page. */
  start: number;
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
    // Nested boxes of other pages would show up empty here; one that is still running
    // from the page before reaches past the first line of this one.
    const nested = c.nested?.filter(
      (n) => n.y + n.height > slice.start && n.y - slice.shift < slice.limit,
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

/**
 * The page break, raised above a nested cell it would cut through (#2926). A cell
 * too tall for a page is cut through anyway.
 */
function breakAbove(c: PendingCell, shift: number, limit: number, firstBottom: number): number {
  let cut = limit;
  for (const cell of c.nested ?? []) {
    const top = cell.y - shift;
    if (cell.height > limit || top <= 0) continue;
    if (top < cut && top + cell.height > limit && top >= firstBottom - cell.height) cut = top;
  }
  return cut;
}

/**
 * How far continued content moves up. A nested cell starting on this page starts at
 * the top; one already running keeps the room its first line had inside it.
 */
function continuedShift(c: PendingCell, next: LayoutLine): number {
  const holder = c.nested?.filter((cell) => cell.lines.includes(next)).at(-1);
  if (!holder) return next.y - (c.lines[0]?.y ?? 0);
  const first = holder.lines[0] ?? next;
  return first === next ? holder.y : next.y - (first.y - holder.y);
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
  const start = next && from > 0 ? next.y : 0;
  if (c.vMerge === "continue") return { lines, shift, limit, start };
  for (let idx = from; idx < c.lines.length; idx++) {
    const line = c.lines[idx];
    if (!line || (line.y - shift + line.height > limit && lines.length > 0)) break;
    lines.push({ ...line, x: line.x + colShift, y: y + line.y - shift });
  }
  return { lines, shift, limit, start };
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
      // The last page also has to hold the bottom of the nested boxes.
      for (const nested of c.nested ?? []) {
        const bottom = Math.min(slice.limit, nested.y + nested.height - slice.shift);
        if (nested.y + nested.height > slice.start) maxBottom = Math.max(maxBottom, bottom);
      }
      return slice;
    });
    const more = hasMore();
    const sliceH = more ? availH : Math.max(22, maxBottom + cellPad);
    emitSplitRowSlice(row, slices, y, colShift, sliceH, first, offsets, cb);
    cb.setY(y + sliceH);
    if (more) breakPage();
  }
}
