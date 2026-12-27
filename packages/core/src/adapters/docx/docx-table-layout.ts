import { VellumError } from "../../errors.js";
import { DOCX_MAX_TABLE_COLS } from "../office-limits.js";
import type {
  LayoutCell,
  LayoutChart,
  LayoutImage,
  LayoutLine,
  LayoutShape,
} from "./docx-layout.js";
import { isVerticalTextDirection } from "./docx-table-borders.js";
import { buildFloatTableRect, type FloatTableRect } from "./docx-table-float.js";
import type {
  DocxCellMediaBlock,
  DocxParagraph,
  DocxTable,
  DocxTableBorders,
  DocxTextDirection,
} from "./docx-types.js";

function computeColWidths(table: DocxTable, contentWidth: number): number[] {
  const totalCols = Math.max(
    table.colWidths.length,
    ...table.rows.map(
      (r, i) => (table.rowGridBefore?.[i] ?? 0) + r.reduce((s, c) => s + c.colSpan, 0),
    ),
    1,
  );
  if (totalCols > DOCX_MAX_TABLE_COLS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `DOCX table column count (${totalCols}) exceeds safety limit (${DOCX_MAX_TABLE_COLS}).`,
    );
  }
  if (table.colWidths.length === totalCols) {
    const sum = table.colWidths.reduce((s, w) => s + w, 0);
    const scale = sum > contentWidth ? contentWidth / sum : 1;
    return table.colWidths.map((w) => w * scale);
  }
  return Array.from({ length: totalCols }, () => contentWidth / totalCols);
}

interface PositionedCellMedia {
  block: DocxCellMediaBlock;
  relX: number;
  relY: number;
  width: number;
  height: number;
}

interface PendingCell {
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

interface PendingRow {
  rowHeight: number;
  cells: PendingCell[];
}

export interface TableLayoutCallbacks {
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

function buildLayoutCell(
  c: PendingCell,
  y: number,
  height: number,
  colShift: number,
  lines: LayoutLine[],
  floatRect?: FloatTableRect,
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

function emitWholeRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
  fixedY?: number,
  fixedShift?: number,
  floatRect?: FloatTableRect,
): void {
  if (
    fixedY === undefined &&
    cb.getY() + row.rowHeight > cb.bottomLimit &&
    cb.getY() > cb.marginTop
  ) {
    cb.newPage();
    activeVMerge.clear();
  }
  const y = fixedY ?? cb.getY();
  const colShift = fixedShift ?? (cb.getStartX?.() ?? cb.startX) - cb.startX;
  for (const c of row.cells) {
    if (c.vMerge === "continue") {
      const owner = activeVMerge.get(c.colStart);
      if (owner) owner.height += row.rowHeight;
      continue;
    }
    const positionedLines = c.lines.map((l) => ({ ...l, x: l.x + colShift, y: y + l.y }));
    const layoutCell = buildLayoutCell(c, y, row.rowHeight, colShift, positionedLines, floatRect);
    cb.pushCell(layoutCell);
    cb.recordLines(positionedLines);
    emitCellMedia(c.media, y, colShift, cb);
    if (c.vMerge === "restart") activeVMerge.set(c.colStart, layoutCell);
    else activeVMerge.delete(c.colStart);
  }
  if (fixedY === undefined) cb.setY(y + row.rowHeight);
}

function emitSplitRowSlice(
  row: PendingRow,
  slices: LayoutLine[][],
  y: number,
  colShift: number,
  sliceH: number,
  isFirstSlice: boolean,
  cb: TableLayoutCallbacks,
): void {
  for (let i = 0; i < row.cells.length; i++) {
    const c = row.cells[i];
    if (!c || c.vMerge === "continue") continue;
    const sliceLines = slices[i] ?? [];
    cb.pushCell(buildLayoutCell(c, y, sliceH, colShift, sliceLines));
    cb.recordLines(sliceLines);
    if (isFirstSlice && c.media.length > 0) emitCellMedia(c.media, y, colShift, cb);
  }
}

function emitSplitRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  cellPad: number,
  activeVMerge: Map<number, LayoutCell>,
): void {
  activeVMerge.clear();
  const offsets = row.cells.map(() => 0);
  let consumedY = 0;
  const hasMore = (): boolean =>
    row.cells.some((c, i) => c.vMerge !== "continue" && (offsets[i] ?? 0) < c.lines.length);

  while (hasMore()) {
    if (cb.getY() + 22 > cb.bottomLimit && cb.getY() > cb.marginTop) cb.newPage();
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
    emitSplitRowSlice(row, slices, y, colShift, sliceH, consumedY === 0, cb);
    cb.setY(y + sliceH);
    consumedY += sliceH;
    if (more) cb.newPage();
  }
}

function resolveCellInnerWidth(
  isVertical: boolean,
  spanW: number,
  cellPad: number,
  explicitRowH: number | undefined,
): number {
  if (!isVertical) return Math.max(12, spanW - cellPad * 2);
  return explicitRowH && explicitRowH > cellPad * 2
    ? Math.max(12, explicitRowH - cellPad * 2)
    : 1000;
}

function layoutCellContent(
  cell: DocxTable["rows"][number][number],
  startX: number,
  spanW: number,
  cellPad: number,
  isVertical: boolean,
  explicitRowH: number | undefined,
  cb: TableLayoutCallbacks,
): { lines: LayoutLine[]; media: PositionedCellMedia[]; cy: number } {
  let cy = cellPad;
  const lines: LayoutLine[] = [];
  const media: PositionedCellMedia[] = [];
  if (cell.vMerge === "continue") return { lines, media, cy };
  const innerW = resolveCellInnerWidth(isVertical, spanW, cellPad, explicitRowH);
  for (const para of cell.paragraphs) {
    const laid = cb.layoutParagraph(para, startX + cellPad, cy, innerW);
    lines.push(...laid.lines);
    cy += laid.totalHeight;
  }
  const mW = Math.max(12, spanW - cellPad * 2);
  for (const blk of cell.media ?? []) {
    const scale = blk.widthPt > mW ? mW / blk.widthPt : 1;
    const drawW = blk.widthPt * scale;
    const drawH = blk.heightPt * scale;
    media.push({ block: blk, relX: startX + cellPad, relY: cy, width: drawW, height: drawH });
    cy += drawH + 4;
  }
  return { lines, media, cy };
}

function buildPendingCell(
  cell: DocxTable["rows"][number][number],
  colStart: number,
  startX: number,
  spanW: number,
  cellPad: number,
  explicitRowH: number | undefined,
  cb: TableLayoutCallbacks,
): PendingCell {
  const isVertical = isVerticalTextDirection(cell.textDirection);
  const { lines, media, cy } = layoutCellContent(
    cell,
    startX,
    spanW,
    cellPad,
    isVertical,
    explicitRowH,
    cb,
  );
  const height = isVertical
    ? Math.max(22, ...lines.map((l) => l.width + cellPad * 2))
    : Math.max(22, cy + cellPad);
  return {
    colStart,
    colSpan: cell.colSpan,
    startX,
    spanW,
    shading: cell.shading,
    ...(cell.borderColor ? { borderColor: cell.borderColor } : {}),
    ...(cell.borderSizePt !== undefined ? { borderSizePt: cell.borderSizePt } : {}),
    ...(cell.borders !== undefined ? { borders: cell.borders } : {}),
    ...(cell.textDirection ? { textDirection: cell.textDirection } : {}),
    vMerge: cell.vMerge,
    lines,
    media,
    height,
  };
}

function resolveTableOriginX(
  table: DocxTable,
  cb: TableLayoutCallbacks,
  tableWidth: number,
): number {
  if (table.floating) {
    const anchorX = table.floating.horzAnchor === "page" ? 0 : cb.startX;
    return anchorX + table.floating.xPt;
  }
  if (table.align === "center") return cb.startX + Math.max(0, (cb.contentWidth - tableWidth) / 2);
  if (table.align === "right") return cb.startX + Math.max(0, cb.contentWidth - tableWidth);
  return cb.startX + (table.indentPt ?? 0);
}

export function layoutDocxTable(table: DocxTable, cb: TableLayoutCallbacks): void {
  const colWidths = computeColWidths(table, cb.contentWidth);
  const tableWidth = colWidths.reduce((s, w) => s + w, 0);
  const baseStartX = resolveTableOriginX(table, cb, tableWidth);
  const cellPad = 6;
  const rows: PendingRow[] = table.rows.map((row, rIdx) => {
    const rh = table.rowHeights?.[rIdx];
    let colIdx = table.rowGridBefore?.[rIdx] ?? 0;
    const cells = row.map((cell) => {
      const colStart = colIdx;
      const spanW = colWidths.slice(colIdx, colIdx + cell.colSpan).reduce((s, w) => s + w, 0);
      const startX = baseStartX + colWidths.slice(0, colIdx).reduce((s, w) => s + w, 0);
      colIdx += cell.colSpan;
      return buildPendingCell(cell, colStart, startX, spanW, cellPad, rh?.heightPt, cb);
    });
    const contentH = Math.max(...cells.map((c) => c.height), 22);
    const rowHeight =
      rh?.rule === "exact" && rh.heightPt > 0 ? rh.heightPt : Math.max(contentH, rh?.heightPt ?? 0);
    return { rowHeight, cells };
  });

  const activeVMerge = new Map<number, LayoutCell>();
  if (table.floating) {
    const f = table.floating;
    const anchorY =
      f.vertAnchor === "page" ? 0 : f.vertAnchor === "text" ? cb.getY() : cb.marginTop;
    const originY = anchorY + f.yPt;
    const totalH = rows.reduce((s, r) => s + r.rowHeight, 0);
    const floatRect = buildFloatTableRect(baseStartX, originY, tableWidth, totalH, f);
    let cy = originY;
    for (const row of rows) {
      emitWholeRow(row, cb, activeVMerge, cy, 0, floatRect);
      cy += row.rowHeight;
    }
    return;
  }

  const maxPageH = Math.max(22, cb.bottomLimit - cb.marginTop);
  for (const row of rows) {
    if (row.rowHeight > maxPageH) {
      emitSplitRow(row, cb, cellPad, activeVMerge);
    } else {
      emitWholeRow(row, cb, activeVMerge);
    }
  }
  cb.setY(cb.getY() + 8);
}
