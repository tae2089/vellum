import { VellumError } from "../../errors.js";
import { DOCX_MAX_TABLE_COLS } from "../office-limits.js";
import type { LayoutCell, LayoutLine } from "./docx-layout.js";
import type { DocxParagraph, DocxTable } from "./docx-types.js";

function computeColWidths(table: DocxTable, contentWidth: number): number[] {
  const totalCols = Math.max(
    table.colWidths.length,
    ...table.rows.map((r) => r.reduce((s, c) => s + c.colSpan, 0)),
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

interface PendingRow {
  rowHeight: number;
  cells: Array<{
    colStart: number;
    colSpan: number;
    startX: number;
    spanW: number;
    shading?: string;
    vMerge?: "restart" | "continue";
    lines: LayoutLine[];
  }>;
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
  recordLines: (lines: LayoutLine[]) => void;
  layoutParagraph: (
    para: DocxParagraph,
    x: number,
    y: number,
    maxWidth: number,
  ) => { lines: LayoutLine[]; totalHeight: number };
}

function emitWholeRow(
  row: PendingRow,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
): void {
  if (cb.getY() + row.rowHeight > cb.bottomLimit && cb.getY() > cb.marginTop) {
    cb.newPage();
    activeVMerge.clear();
  }
  const y = cb.getY();
  const colShift = (cb.getStartX?.() ?? cb.startX) - cb.startX;
  for (const c of row.cells) {
    if (c.vMerge === "continue") {
      const owner = activeVMerge.get(c.colStart);
      if (owner) owner.height += row.rowHeight;
      continue;
    }
    const positionedLines = c.lines.map((l) => ({ ...l, x: l.x + colShift, y: y + l.y }));
    const layoutCell: LayoutCell = {
      x: c.startX + colShift,
      y,
      width: c.spanW,
      height: row.rowHeight,
      shading: c.shading,
      lines: positionedLines,
    };
    cb.pushCell(layoutCell);
    cb.recordLines(positionedLines);
    if (c.vMerge === "restart") activeVMerge.set(c.colStart, layoutCell);
    else activeVMerge.delete(c.colStart);
  }
  cb.setY(y + row.rowHeight);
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
    if (cb.getY() + 22 > cb.bottomLimit && cb.getY() > cb.marginTop) {
      cb.newPage();
    }
    const y = cb.getY();
    const availH = Math.max(22, cb.bottomLimit - y);
    const colShift = (cb.getStartX?.() ?? cb.startX) - cb.startX;
    let maxBottom = 0;
    const slices: LayoutLine[][] = row.cells.map((c, i) => {
      if (c.vMerge === "continue") return [];
      const startIdx = offsets[i] ?? 0;
      const slice: LayoutLine[] = [];
      let idx = startIdx;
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
    for (let i = 0; i < row.cells.length; i++) {
      const c = row.cells[i];
      if (!c || c.vMerge === "continue") continue;
      const sliceLines = slices[i] ?? [];
      cb.pushCell({
        x: c.startX + colShift,
        y,
        width: c.spanW,
        height: sliceH,
        shading: c.shading,
        lines: sliceLines,
      });
      cb.recordLines(sliceLines);
    }
    cb.setY(y + sliceH);
    consumedY += sliceH;
    if (more) cb.newPage();
  }
}

export function layoutDocxTable(table: DocxTable, cb: TableLayoutCallbacks): void {
  const colWidths = computeColWidths(table, cb.contentWidth);
  const cellPad = 6;
  const rows: PendingRow[] = table.rows.map((row) => {
    let colIdx = 0;
    const cells = row.map((cell) => {
      const colStart = colIdx;
      const spanW = colWidths.slice(colIdx, colIdx + cell.colSpan).reduce((s, w) => s + w, 0);
      const startX = cb.startX + colWidths.slice(0, colIdx).reduce((s, w) => s + w, 0);
      colIdx += cell.colSpan;
      let cy = cellPad;
      const lines: LayoutLine[] = [];
      if (cell.vMerge !== "continue") {
        for (const para of cell.paragraphs) {
          const laid = cb.layoutParagraph(para, startX + cellPad, cy, spanW - cellPad * 2);
          lines.push(...laid.lines);
          cy += laid.totalHeight;
        }
      }
      return {
        colStart,
        colSpan: cell.colSpan,
        startX,
        spanW,
        shading: cell.shading,
        vMerge: cell.vMerge,
        lines,
        height: Math.max(22, cy + cellPad),
      };
    });
    return { rowHeight: Math.max(...cells.map((c) => c.height), 22), cells };
  });

  const maxPageH = Math.max(22, cb.bottomLimit - cb.marginTop);
  const activeVMerge = new Map<number, LayoutCell>();
  for (const row of rows) {
    if (row.rowHeight > maxPageH) {
      emitSplitRow(row, cb, cellPad, activeVMerge);
    } else {
      emitWholeRow(row, cb, activeVMerge);
    }
  }
  cb.setY(cb.getY() + 8);
}
