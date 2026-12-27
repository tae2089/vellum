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
  lines: LayoutLine[];
  media: PositionedCellMedia[];
  height: number;
}

export interface PendingRow {
  gap?: number;
  rowHeight: number;
  cells: PendingCell[];
}

export interface TableLayoutCallbacks {
  positionMedia?: (item: PositionedCellMedia) => void;
  tableIndex?: number;
  startX: number;
  getStartX?: () => number;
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
      cb.pushImage?.({ mediaPath: m.block.mediaPath, x, y, width: m.width, height: m.height });
    } else if (m.block.kind === "shape") {
      cb.pushShape?.({
        shapeType: m.block.shapeType,
        x,
        y,
        width: m.width,
        height: m.height,
        ...(m.block.fill ? { fill: m.block.fill } : {}),
        ...(m.block.stroke ? { stroke: m.block.stroke } : {}),
        ...(m.block.text ? { text: m.block.text } : {}),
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
    if (owner) owner.height += rowHeight;
    return;
  }
  const positionedLines = c.lines.map((l) => ({
    ...l,
    x: l.x + colShift,
    y: y + l.y,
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
  pushWithNested(c, layoutCell, cb);
  if (!opts.isRepeatedHeader) cb.recordLines(positionedLines);
  emitCellMedia(c.media, y, colShift, cb);
  if (c.vMerge === "restart") activeVMerge.set(c.colStart, layoutCell);
  else activeVMerge.delete(c.colStart);
}

export function emitWholeRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
  opts: EmitRowOpts = {},
): void {
  maybeBreakBeforeRow(row.rowHeight, cb, activeVMerge, opts);
  const y = opts.fixedY ?? cb.getY();
  const colShift = opts.fixedShift ?? (cb.getStartX?.() ?? cb.startX) - cb.startX;
  const gap = row.gap ?? 0;
  for (const c of row.cells) {
    const height = c.vMerge === "continue" ? row.rowHeight : row.rowHeight - gap;
    emitRowCell(c, height, y + gap / 2, colShift, cb, activeVMerge, opts);
  }
  if (opts.fixedY === undefined) cb.setY(y + row.rowHeight);
}

function emitSplitRowSlice(
  row: PendingRow,
  slices: LayoutLine[][],
  y: number,
  colShift: number,
  sliceH: number,
  consumedY: number,
  offsets: number[],
  cb: TableLayoutCallbacks,
): void {
  for (let i = 0; i < row.cells.length; i++) {
    const c = row.cells[i];
    if (!c || c.vMerge === "continue") continue;
    const sliceLines = slices[i] ?? [];
    pushWithNested(
      c,
      buildLayoutCell(c, y, sliceH, colShift, sliceLines),
      cb,
      (offsets[i] ?? 0) - sliceLines.length,
      consumedY,
    );
    cb.recordLines(sliceLines);
    if (consumedY === 0 && c.media.length > 0) emitCellMedia(c.media, y, colShift, cb);
  }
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
  let consumedY = 0;
  const hasMore = (): boolean =>
    row.cells.some((c, i) => c.vMerge !== "continue" && (offsets[i] ?? 0) < c.lines.length);
  const breakPage = () => (onPageBreak ? onPageBreak() : cb.newPage());

  while (hasMore()) {
    if (cb.getY() + 22 > cb.bottomLimit && cb.getY() > cb.marginTop) breakPage();
    const y = cb.getY();
    const availH = Math.max(22, cb.bottomLimit - y);
    const colShift = (cb.getStartX?.() ?? cb.startX) - cb.startX;
    let maxBottom = 0;
    const slices: LayoutLine[][] = row.cells.map((c, i) => {
      if (c.vMerge === "continue") return [];
      const slice: LayoutLine[] = [];
      let idx = offsets[i] ?? 0;
      while (idx < c.lines.length) {
        const line = c.lines[idx];
        if (!line) break;
        const relBottom = line.y - consumedY + line.height;
        if (relBottom > availH - cellPad && slice.length > 0) break;
        slice.push({ ...line, x: line.x + colShift, y: y + (line.y - consumedY) });
        maxBottom = Math.max(maxBottom, relBottom);
        idx += 1;
      }
      offsets[i] = idx;
      return slice;
    });
    const more = hasMore();
    const sliceH = more ? availH : Math.max(22, maxBottom + cellPad);
    emitSplitRowSlice(row, slices, y, colShift, sliceH, consumedY, offsets, cb);
    cb.setY(y + sliceH);
    consumedY += sliceH;
    if (more) breakPage();
  }
}

export function emitRepeatedHeaderRows(headerRows: PendingRow[], cb: TableLayoutCallbacks): void {
  const hdrVMerge = new Map<number, LayoutCell>();
  for (const hRow of headerRows) emitWholeRow(hRow, cb, hdrVMerge, { isRepeatedHeader: true });
}
