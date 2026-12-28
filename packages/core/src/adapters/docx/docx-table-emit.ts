import type {
  LayoutCell,
  LayoutChart,
  LayoutImage,
  LayoutLine,
  LayoutShape,
} from "./docx-layout.js";
import type { LayoutClip } from "./docx-layout-types.js";
import { VERTICAL_CELL_PAD } from "./docx-page/vertical-cell.js";
import { pageAnchoredY } from "./docx-table/cell-float.js";
import type { ShadingPattern } from "./docx-table/shading-pattern-props.js";
import type { FloatTableRect } from "./docx-table-float.js";
import type {
  DocxCellMediaBlock,
  DocxPageSetup,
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
  /** Relative to the cell like `relX` and `relY`. */
  clip?: LayoutClip;
}

export interface PendingCell {
  nested?: LayoutCell[];
  colStart: number;
  colSpan: number;
  startX: number;
  spanW: number;
  shading?: string;
  shadingPattern?: ShadingPattern;
  borderColor?: string;
  borderSizePt?: number;
  borders?: DocxTableBorders;
  textDirection?: DocxTextDirection;
  vMerge?: "restart" | "continue";
  vAlign?: "center" | "bottom";
  /** `w:vAlign` of a vertical cell: the share of the free width before its columns (#3438). */
  acrossShare?: number;
  /** Exact-height row whose text runs past it. */
  clipContent?: boolean;
  clipHeight?: number;
  lines: LayoutLine[];
  media: PositionedCellMedia[];
  height: number;
}

export interface PendingRow {
  /** The row must not be continued on another page (`w:cantSplit`, exact heights). */
  whole?: boolean;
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
  /** Whether the current page is an even one of a document with mirrored margins. */
  mirroredPage?: () => boolean;
  /** The section being laid out, whose grid cells may follow (#3427). */
  pageSetup?: () => DocxPageSetup;
  /** How far a table may reach past the text before it leaves the page. */
  overhang?: () => number;
  /** The document adds the spaces between two paragraphs instead of keeping the larger. */
  addSpacing?: boolean;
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

/** How far the columns of a vertical cell move across it. */
function acrossShift(c: PendingCell): number {
  if (!c.acrossShare || !c.lines.length) return 0;
  const first = c.lines[0]?.y ?? 0;
  const used = Math.max(...c.lines.map((line) => line.y - first + line.height));
  return Math.max(0, c.spanW - VERTICAL_CELL_PAD * 2 - used) * c.acrossShare;
}

export function buildLayoutCell(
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
    ...(c.shadingPattern ? { shadingPattern: c.shadingPattern } : {}),
    ...(c.borderColor ? { borderColor: c.borderColor } : {}),
    ...(c.borderSizePt !== undefined ? { borderSizePt: c.borderSizePt } : {}),
    ...(c.borders !== undefined ? { borders: c.borders } : {}),
    ...(c.textDirection ? { textDirection: c.textDirection } : {}),
    ...(acrossShift(c) > 0 ? { acrossShift: acrossShift(c) } : {}),
    ...(floatRect ? { floatRect } : {}),
    ...(isRepeatedHeader ? { isRepeatedHeader: true } : {}),
    ...(c.clipContent ? { clipContent: true } : {}),
    lines,
  };
}

/** Places one drawing, behind the text when its anchor says so (#3446). */
function pushDrawing(
  m: PositionedCellMedia,
  box: { x: number; y: number; width: number; height: number; clip?: LayoutClip },
  cb: TableLayoutCallbacks,
): void {
  const behind = "anchor" in m.block && Boolean(m.block.anchor?.behind);
  if (m.block.kind === "image") {
    cb.pushImage?.({ ...m.block, ...box, ...(behind ? { behindDoc: true } : {}) });
  } else if (m.block.kind === "shape") {
    cb.pushShape?.({ ...m.block, ...box, ...(behind ? { behind: true } : {}) });
  } else if (m.block.kind === "chart") {
    cb.pushChart?.({ chart: m.block.chart, ...box });
  }
}

export function emitCellMedia(
  items: PositionedCellMedia[],
  pageY: number,
  colShift: number,
  cb: TableLayoutCallbacks,
): void {
  for (const m of items) {
    const x = m.relX + colShift;
    const anchor = "anchor" in m.block ? m.block.anchor : undefined;
    // A nested table's list keeps the cell position; the outer row settles the page one.
    const fixed = anchor && !cb.positionMedia ? pageAnchoredY(anchor, cb.marginTop) : undefined;
    const y = fixed ?? pageY + m.relY;
    const clip = m.clip && { ...m.clip, x: m.clip.x + colShift, y: pageY + m.clip.y };
    if (cb.positionMedia) {
      cb.positionMedia({ ...m, relX: x, relY: y, clip });
      continue;
    }
    pushDrawing(m, { x, y, width: m.width, height: m.height, ...(clip ? { clip } : {}) }, cb);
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
export function pushWithNested(
  c: PendingCell,
  parent: LayoutCell,
  cb: TableLayoutCallbacks,
  offset = 0,
  consumed = 0,
  /** A merge's box grows with the rows below, so it does not bound what it holds. */
  grows = false,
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
    const end = cell.y + cell.height - consumed;
    const bottom = grows ? end : Math.min(parent.height, end);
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

/**
 * A further row of a merge: its box grows, or after a page break, which leaves none, one
 * is opened that looks like its start (#2725).
 */
export function continueMergedCell(
  c: PendingCell,
  rowHeight: number,
  y: number,
  colShift: number,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
): void {
  const owner = activeVMerge.get(c.colStart);
  if (owner) {
    growMergedCell(owner, rowHeight);
    return;
  }
  const source = mergeSources.get(activeVMerge)?.get(c.colStart);
  if (!source) return;
  const cell = buildLayoutCell(source, y, rowHeight, colShift, []);
  cb.pushCell(cell);
  activeVMerge.set(c.colStart, cell);
}

/** Notes the box a merge starts in, for the rows that continue it. */
export function openMergedCell(
  c: PendingCell,
  box: LayoutCell,
  activeVMerge: Map<number, LayoutCell>,
): void {
  activeVMerge.set(c.colStart, box);
  mergeSources.set(activeVMerge, (mergeSources.get(activeVMerge) ?? new Map()).set(c.colStart, c));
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
    continueMergedCell(c, rowHeight, y, colShift, cb, activeVMerge);
    return;
  }
  const aligned = c.vAlign && { content: c.height, share: c.vAlign === "center" ? 0.5 : 1 };
  const top = y + (aligned ? alignmentOffset(rowHeight, aligned) : 0);
  const clip = c.clipHeight
    ? { x: c.startX + colShift, y, width: c.spanW, height: c.clipHeight }
    : undefined;
  const positionedLines = c.lines.map((l) => ({
    ...l,
    ...(clip ? { clip } : {}),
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
  pushWithNested(c, layoutCell, cb, 0, y - top, c.vMerge === "restart");
  // Repeats are recorded too, marked, so that their links stay clickable (#2943).
  cb.recordLines(positionedLines);
  emitCellMedia(c.media, top, colShift, cb);
  if (c.vMerge === "restart") openMergedCell(c, layoutCell, activeVMerge);
  else activeVMerge.delete(c.colStart);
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

export function emitRepeatedHeaderRows(headerRows: PendingRow[], cb: TableLayoutCallbacks): void {
  const hdrVMerge = new Map<number, LayoutCell>();
  for (const hRow of headerRows) emitWholeRow(hRow, cb, hdrVMerge, { isRepeatedHeader: true });
}
