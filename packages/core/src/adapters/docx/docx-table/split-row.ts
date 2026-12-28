import type { LayoutCell, LayoutLine } from "../docx-layout-types.js";
import { linesBeforeBreak } from "../docx-para/widow-control.js";
import {
  buildLayoutCell,
  continueMergedCell,
  emitCellMedia,
  openMergedCell,
  type PendingCell,
  type PendingRow,
  type PositionedCellMedia,
  pushWithNested,
  type TableLayoutCallbacks,
} from "../docx-table-emit.js";
import { cellLead } from "./row-break.js";

interface RowSlice {
  lines: LayoutLine[];
  /** How far up the cell's lines move on this page. */
  shift: number;
  /** Where on the page the cell's content stops. */
  limit: number;
  /** Row position of the first line shown on this page. */
  start: number;
  /** Pictures, shapes and charts shown on this page (#3483). */
  media: PositionedCellMedia[];
}

function emitSplitRowSlice(
  row: PendingRow,
  slices: RowSlice[],
  y: number,
  colShift: number,
  sliceH: number,
  offsets: number[],
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
): void {
  for (let i = 0; i < row.cells.length; i++) {
    const c = row.cells[i];
    const slice = slices[i];
    if (!c || !slice) continue;
    // A merge running through this row keeps its box on every page of it (#3432).
    if (c.vMerge === "continue") {
      continueMergedCell(c, sliceH, y, colShift, cb, activeVMerge);
      continue;
    }
    // Nested boxes of other pages would show up empty here; one that is still running
    // from the page before reaches past the first line of this one.
    alignSlice(c, slice, y, sliceH);
    const nested = c.nested?.filter(
      (n) => n.y + n.height > slice.start && n.y - slice.shift < slice.limit,
    );
    const box = buildLayoutCell(c, y, sliceH, colShift, slice.lines);
    // The rows below go on from the box of the last page.
    if (c.vMerge === "restart") openMergedCell(c, box, activeVMerge);
    else activeVMerge.delete(c.colStart);
    pushWithNested({ ...c, nested }, box, cb, (offsets[i] ?? 0) - slice.lines.length, slice.shift);
    cb.recordLines(slice.lines);
    const media = slice.media.map((m) => ({ ...m, relY: m.relY - slice.shift }));
    emitCellMedia(media, y, colShift, cb);
  }
}

/**
 * The page break, raised above a nested cell or a drawing it would cut through
 * (#2926, #3483). One too tall for a page is cut through anyway.
 */
function breakAbove(
  c: PendingCell,
  media: readonly PositionedCellMedia[],
  shift: number,
  limit: number,
  firstBottom: number,
  pageHeight: number,
): number {
  let cut = limit;
  for (const cell of c.nested ?? []) {
    const top = cell.y - shift;
    if (cell.height > limit || top <= 0) continue;
    if (top < cut && top + cell.height > limit && top >= firstBottom - cell.height) cut = top;
  }
  for (const item of media) {
    const top = item.relY - shift;
    if (item.height > pageHeight || top <= 0) continue;
    if (top < cut && top + item.height > limit) cut = top;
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

/** Where the content still to show starts, which goes to the top of the next page. */
function restartShift(
  c: PendingCell,
  next: LayoutLine | undefined,
  media: readonly PositionedCellMedia[],
): number {
  const lines = next ? continuedShift(c, next) : Number.POSITIVE_INFINITY;
  const shift = Math.min(lines, ...media.map((item) => item.relY));
  return Number.isFinite(shift) ? shift : 0;
}

/** Moves a piece down its share of the room left in it, as the cell's `w:vAlign` says (#3439). */
function alignSlice(c: PendingCell, slice: RowSlice, y: number, sliceH: number): void {
  if (!c.vAlign || c.nested?.length) return;
  const bottoms = [
    ...slice.lines.map((line) => line.y - y + line.height),
    ...slice.media.map((item) => item.relY - slice.shift + item.height),
  ];
  const room = sliceH - Math.max(...bottoms);
  if (!(room > 0) || !bottoms.length) return;
  const down = room * (c.vAlign === "center" ? 0.5 : 1);
  for (const line of slice.lines) line.y += down;
  slice.shift -= down;
}

/** Takes lines off this page again when the next one would hold a single line (#3722). */
function keepLinesTogether(shown: LayoutLine[], next: LayoutLine | undefined): void {
  const at = next?.paragraphLine;
  if (!at?.index || !shown.length) return;
  const here = Math.min(at.index, shown.length);
  const rest = at.count - at.index;
  const kept = linesBeforeBreak(here, here + rest, at.widowControl);
  // A page that would stay empty takes what fits.
  if (here - kept < shown.length) shown.length -= here - kept;
}

/** The content of one cell that fits below `y`; continued text restarts at the top (#2736). */
function sliceCell(
  c: PendingCell,
  from: number,
  shown: ReadonlySet<PositionedCellMedia>,
  y: number,
  colShift: number,
  pageLimit: number,
  pageHeight: number,
): RowSlice {
  const lines: LayoutLine[] = [];
  const next = c.lines[from];
  const waiting = c.media.filter((item) => !shown.has(item));
  const continued = from > 0 || shown.size > 0;
  const shift = continued ? restartShift(c, next, waiting) : 0;
  const firstBottom = next ? next.y - shift + next.height : 0;
  const limit = breakAbove(c, waiting, shift, pageLimit, firstBottom, pageHeight);
  const start = next && continued ? next.y : 0;
  if (c.vMerge === "continue") return { lines, shift, limit, start, media: [] };
  // A first line may overrun the page, but not into the room a drawing was moved for.
  const moved = waiting.some((item) => item.relY - shift === limit && limit < pageLimit);
  for (let idx = from; idx < c.lines.length; idx++) {
    const line = c.lines[idx];
    const over = line && line.y - shift + line.height > limit;
    if (!line || (over && (lines.length > 0 || moved))) break;
    lines.push({ ...line, x: line.x + colShift, y: y + line.y - shift });
  }
  keepLinesTogether(lines, c.lines[from + lines.length]);
  const media = waiting.filter((item) => item.relY - shift < limit);
  return { lines, shift, limit, start, media };
}

/** Cuts every cell of the row at this page's end and notes what has been shown. */
function sliceRow(
  row: PendingRow,
  offsets: number[],
  shown: Array<Set<PositionedCellMedia>>,
  room: { y: number; colShift: number; limit: number; pageHeight: number },
): { slices: RowSlice[]; maxBottom: number } {
  const { y } = room;
  let maxBottom = 0;
  const slices = row.cells.map((c, i) => {
    const done = shown[i] ?? new Set();
    const from = offsets[i] ?? 0;
    const slice = sliceCell(c, from, done, y, room.colShift, room.limit, room.pageHeight);
    offsets[i] = from + slice.lines.length;
    for (const item of slice.media) {
      done.add(item);
      maxBottom = Math.max(maxBottom, item.relY - slice.shift + item.height);
    }
    for (const line of slice.lines) maxBottom = Math.max(maxBottom, line.y - y + line.height);
    // The last page also has to hold the bottom of the nested boxes.
    for (const nested of c.nested ?? []) {
      const bottom = Math.min(slice.limit, nested.y + nested.height - slice.shift);
      if (nested.y + nested.height > slice.start) maxBottom = Math.max(maxBottom, bottom);
    }
    return slice;
  });
  return { slices, maxBottom };
}

export function emitSplitRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  cellPad: number,
  activeVMerge: Map<number, LayoutCell>,
  onPageBreak?: () => void,
): void {
  const offsets = row.cells.map(() => 0);
  const shown = row.cells.map(() => new Set<PositionedCellMedia>());
  const hasMore = (): boolean =>
    row.cells.some(
      (c, i) =>
        c.vMerge !== "continue" &&
        ((offsets[i] ?? 0) < c.lines.length || (shown[i]?.size ?? 0) < c.media.length),
    );
  // Boxes stay behind on the page they are on.
  const breakPage = () => {
    if (onPageBreak) onPageBreak();
    else cb.newPage();
    activeVMerge.clear();
  };

  const pageHeight = cb.bottomLimit - cb.marginTop - cellPad;
  // Pages in a row that showed nothing; after two, drawings are cut through instead of moved.
  let empty = 0;
  // One line is enough to start the row on this page.
  const least = Math.min(22, ...row.cells.map(({ lines }) => cellLead(lines) || 22));
  while (hasMore()) {
    if (cb.getY() + least > cb.bottomLimit && cb.getY() > cb.marginTop) breakPage();
    const y = cb.getY();
    const availH = Math.max(least, cb.bottomLimit - y);
    const colShift = (cb.getStartX?.() ?? cb.startX) - cb.startX;
    const fits = empty < 2 ? pageHeight : 0;
    const room = { y, colShift, limit: availH, pageHeight: fits };
    const { slices, maxBottom } = sliceRow(row, offsets, shown, room);
    empty = slices.some((slice) => slice.lines.length || slice.media.length) ? 0 : empty + 1;
    const more = hasMore();
    const sliceH = more ? availH : Math.max(maxBottom, Math.min(row.minHeight ?? 0, availH));
    emitSplitRowSlice(row, slices, y, colShift, sliceH, offsets, cb, activeVMerge);
    cb.setY(y + sliceH);
    if (more) breakPage();
  }
}
