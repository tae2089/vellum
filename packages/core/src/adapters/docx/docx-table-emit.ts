import type {
  LayoutCell,
  LayoutChart,
  LayoutImage,
  LayoutLine,
  LayoutShape,
} from "./docx-layout.js";
import type { FloatTableRect } from "./docx-table-float.js";
import type {
  DocxCellMediaBlock,
  DocxParagraph,
  DocxTableBorders,
  DocxTextDirection,
} from "./docx-types.js";

export interface PositionedCellMedia {
  block: DocxCellMediaBlock;
  relX: number;
  relY: number;
  width: number;
  height: number;
}

export interface PendingCell {
  nested?: LayoutCell[];
  colStart: number;
  colSpan: number;
  startX: number;
  spanW: number;
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  borders?: DocxTableBorders;
  textDirection?: DocxTextDirection;
  vMerge?: "restart" | "continue";
  vAlign?: "center" | "bottom";
  lines: LayoutLine[];
  media: PositionedCellMedia[];
  height: number;
}

export interface PendingRow {
  gap?: number;
  rowHeight: number;
  /** `w:trHeight`, the least height the row may have. */
  minHeight?: number;
  /** Height of the merged block starting here, which should not be split (#2853). */
  keepHeight?: number;
  cells: PendingCell[];
}

export interface TableLayoutCallbacks {
  positionMedia?: (item: PositionedCellMedia) => void;
  tableIndex?: number;
  startX: number;
  getStartX?: () => number;
  /** Areas already taken by floating tables and frames on the current page. */
  floatRects?: () => FloatTableRect[];
  contentWidth: number;
  marginTop: number;
  bottomLimit: number;
  getY: () => number;
  setY: (y: number) => void;
  newPage: () => void;
  pushCell: (cell: LayoutCell) => void;
  pushImage?: (img: LayoutImage) => void;
  pushShape?: (shape: LayoutShape) => void;
  pushChart?: (chart: LayoutChart) => void;
  recordLines: (lines: LayoutLine[]) => void;
  layoutParagraph: (
    para: DocxParagraph,
    x: number,
    y: number,
    maxWidth: number,
  ) => { lines: LayoutLine[]; totalHeight: number };
}

export interface EmitRowOpts {
  fixedY?: number;
  fixedShift?: number;
  floatRect?: FloatTableRect;
  isRepeatedHeader?: boolean;
  onPageBreak?: () => void;
}

function buildLayoutCell(
  c: PendingCell,
  y: number,
  height: number,
  colShift: number,
  lines: LayoutLine[],
  floatRect?: FloatTableRect,
  isRepeatedHeader?: boolean,
): LayoutCell {
  return {
    x: c.startX + colShift,
    y,
    width: c.spanW,
    height,
    shading: c.shading,
    ...(c.borderColor ? { borderColor: c.borderColor } : {}),
    ...(c.borderSizePt !== undefined ? { borderSizePt: c.borderSizePt } : {}),
    ...(c.borders !== undefined ? { borders: c.borders } : {}),
    ...(c.textDirection ? { textDirection: c.textDirection } : {}),
    ...(floatRect ? { floatRect } : {}),
    ...(isRepeatedHeader ? { isRepeatedHeader: true } : {}),
    lines,
  };
}

function emitCellMedia(
  items: PositionedCellMedia[],
  pageY: number,
  colShift: number,
  cb: TableLayoutCallbacks,
): void {
  for (const m of items) {
    const x = m.relX + colShift;
    const y = pageY + m.relY;
    if (cb.positionMedia) {
      cb.positionMedia({ ...m, relX: x, relY: y });
      continue;
    }
    if (m.block.kind === "image") {
      cb.pushImage?.({ ...m.block, x, y, width: m.width, height: m.height });
    } else if (m.block.kind === "shape") {
      cb.pushShape?.({
        ...m.block,
        x,
        y,
        width: m.width,
        height: m.height,
      });
    } else if (m.block.kind === "chart") {
      cb.pushChart?.({ chart: m.block.chart, x, y, width: m.width, height: m.height });
    }
  }
}

function maybeBreakBeforeRow(
  rowHeight: number,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
  opts: EmitRowOpts,
): void {
  if (opts.fixedY !== undefined || opts.isRepeatedHeader) return;
  if (cb.getY() + rowHeight <= cb.bottomLimit || cb.getY() <= cb.marginTop) return;
  if (opts.onPageBreak) opts.onPageBreak();
  else {
    cb.newPage();
    activeVMerge.clear();
  }
}

// Nested cells share paragraph objects with the parent reading order. Distribute
// the positioned lines back to their original owners without drawing them twice.
function pushWithNested(
  c: PendingCell,
  parent: LayoutCell,
  cb: TableLayoutCallbacks,
  offset = 0,
  consumed = 0,
) {
  const children = c.nested;
  if (!children?.length) {
    cb.pushCell(parent);
    return;
  }
  const dx = parent.x - c.startX;
  const positions = new Map<LayoutLine, LayoutLine>();
  parent.lines.forEach((line, i) => {
    const original = c.lines[offset + i];
    if (original) positions.set(original, line);
  });
  const nestedLines = new Set<LayoutLine>();
  const visible: LayoutCell[] = [];
  for (const cell of children) {
    const lines: LayoutLine[] = [];
    for (const original of cell.lines) {
      const line = positions.get(original);
      if (line) {
        lines.push(line);
        nestedLines.add(line);
      }
    }
    const top = Math.max(0, cell.y - consumed);
    const bottom = Math.min(parent.height, cell.y + cell.height - consumed);
    if (bottom <= top && !lines.length) continue;
    visible.push({
      ...cell,
      x: cell.x + dx,
      y: parent.y + top,
      height: Math.max(0, bottom - top),
      lines,
      ...(parent.isRepeatedHeader ? { isRepeatedHeader: true } : {}),
      ...(parent.floatRect ? { floatRect: parent.floatRect } : {}),
    });
  }
  parent.lines = parent.lines.filter((l) => !nestedLines.has(l));
  cb.pushCell(parent);
  for (const cell of visible) cb.pushCell(cell);
}

/** Vertically aligned cells that may still grow through `w:vMerge` (#2554). */
const alignedOwners = new WeakMap<LayoutCell, { content: number; share: number }>();

function alignmentOffset(height: number, aligned: { content: number; share: number }): number {
  return Math.max(0, height - aligned.content) * aligned.share;
}

/** Adds a continued row to its merge owner and moves the owner's text along. */
function growMergedCell(owner: LayoutCell, rowHeight: number): void {
  const aligned = alignedOwners.get(owner);
  const before = aligned ? alignmentOffset(owner.height, aligned) : 0;
  owner.height += rowHeight;
  if (!aligned) return;
  const shift = alignmentOffset(owner.height, aligned) - before;
  for (const line of owner.lines) line.y += shift;
}

/** The restart cell of each running merge, per table, for the pages it continues on. */
const mergeSources = new WeakMap<Map<number, LayoutCell>, Map<number, PendingCell>>();

/** After a page break the merge has no box yet: open one that looks like its start (#2725). */
function reopenMergedCell(
  c: PendingCell,
  rowHeight: number,
  y: number,
  colShift: number,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
): void {
  const source = mergeSources.get(activeVMerge)?.get(c.colStart);
  if (!source) return;
  const cell = buildLayoutCell(source, y, rowHeight, colShift, []);
  cb.pushCell(cell);
  activeVMerge.set(c.colStart, cell);
}

function emitRowCell(
  c: PendingCell,
  rowHeight: number,
  y: number,
  colShift: number,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
  opts: EmitRowOpts,
): void {
  if (c.vMerge === "continue") {
    const owner = activeVMerge.get(c.colStart);
    if (owner) growMergedCell(owner, rowHeight);
    else reopenMergedCell(c, rowHeight, y, colShift, cb, activeVMerge);
    return;
  }
  const aligned = c.vAlign && { content: c.height, share: c.vAlign === "center" ? 0.5 : 1 };
  const top = y + (aligned ? alignmentOffset(rowHeight, aligned) : 0);
  const positionedLines = c.lines.map((l) => ({
    ...l,
    x: l.x + colShift,
    y: top + l.y,
    ...(opts.isRepeatedHeader ? { isRepeatedHeader: true } : {}),
  }));
  const layoutCell = buildLayoutCell(
    c,
    y,
    rowHeight,
    colShift,
    positionedLines,
    opts.floatRect,
    opts.isRepeatedHeader,
  );
  if (aligned) alignedOwners.set(layoutCell, aligned);
  pushWithNested(c, layoutCell, cb, 0, y - top);
  // Repeats are recorded too, marked, so that their links stay clickable (#2943).
  cb.recordLines(positionedLines);
  emitCellMedia(c.media, top, colShift, cb);
  if (c.vMerge === "restart") {
    activeVMerge.set(c.colStart, layoutCell);
    mergeSources.set(
      activeVMerge,
      (mergeSources.get(activeVMerge) ?? new Map()).set(c.colStart, c),
    );
  } else activeVMerge.delete(c.colStart);
}

export function emitWholeRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
  opts: EmitRowOpts = {},
): void {
  maybeBreakBeforeRow(row.keepHeight ?? row.rowHeight, cb, activeVMerge, opts);
  const y = opts.fixedY ?? cb.getY();
  const colShift = opts.fixedShift ?? (cb.getStartX?.() ?? cb.startX) - cb.startX;
  const gap = row.gap ?? 0;
  for (const c of row.cells) {
    const height = c.vMerge === "continue" ? row.rowHeight : row.rowHeight - gap;
    emitRowCell(c, height, y + gap / 2, colShift, cb, activeVMerge, opts);
  }
  if (opts.fixedY === undefined) cb.setY(y + row.rowHeight);
}

interface RowSlice {
  lines: LayoutLine[];
  /** How far up the cell's lines move on this page. */
  shift: number;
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
    pushWithNested(
      c,
      buildLayoutCell(c, y, sliceH, colShift, slice.lines),
      cb,
      (offsets[i] ?? 0) - slice.lines.length,
      slice.shift,
    );
    cb.recordLines(slice.lines);
    if (first && c.media.length > 0) emitCellMedia(c.media, y, colShift, cb);
  }
}

/** The lines of one cell that fit below `y`; continued text restarts at the cell's top (#2736). */
function sliceCell(
  c: PendingCell,
  from: number,
  y: number,
  colShift: number,
  limit: number,
): RowSlice {
  const lines: LayoutLine[] = [];
  const next = c.lines[from];
  const shift = from > 0 && next ? next.y - (c.lines[0]?.y ?? 0) : 0;
  if (c.vMerge === "continue") return { lines, shift };
  for (let idx = from; idx < c.lines.length; idx++) {
    const line = c.lines[idx];
    if (!line || (line.y - shift + line.height > limit && lines.length > 0)) break;
    lines.push({ ...line, x: line.x + colShift, y: y + line.y - shift });
  }
  return { lines, shift };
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

export function emitRepeatedHeaderRows(headerRows: PendingRow[], cb: TableLayoutCallbacks): void {
  const hdrVMerge = new Map<number, LayoutCell>();
  for (const hRow of headerRows) emitWholeRow(hRow, cb, hdrVMerge, { isRepeatedHeader: true });
}
