import { VellumError } from "../../errors.js";
import { DOCX_MAX_TABLE_COLS } from "../office-limits.js";
import type { LayoutCell, LayoutLine } from "./docx-layout.js";
import { fitCellParagraph } from "./docx-table/cell-fit.js";
import { cellFloats, placeCellMedia } from "./docx-table/cell-float.js";
import { layoutCellParagraph, rewrapBelow } from "./docx-table/cell-paragraph.js";
import { computeColumnWidths } from "./docx-table/column-widths.js";
import { clipExactRows } from "./docx-table/exact-clip.js";
import { spreadMergedHeights } from "./docx-table/merged-height.js";
import { widenForNoWrap } from "./docx-table/no-wrap-widths.js";
import { emitSplitRow } from "./docx-table/split-row.js";
import { onTableGrid } from "./docx-table/table-grid.js";
import { isVerticalTextDirection } from "./docx-table-borders.js";
import {
  emitRepeatedHeaderRows,
  emitWholeRow,
  type PendingCell,
  type PendingRow,
  type PositionedCellMedia,
  type TableLayoutCallbacks,
} from "./docx-table-emit.js";
import {
  buildFloatTableRect,
  clearOfFloats,
  floatOriginX,
  floatOriginY,
} from "./docx-table-float.js";
import type {
  DocxCellMargins,
  DocxParagraph,
  DocxTable,
  DocxTableRowHeight,
} from "./docx-types.js";

export type { TableLayoutCallbacks } from "./docx-table-emit.js";

/** One default text line, for rows with neither content nor a height of their own. */
const EMPTY_ROW_HEIGHT_PT = 16;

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
  return computeColumnWidths(table, totalCols, contentWidth);
}

function layoutCellContent(
  cell: DocxTable["rows"][number][number],
  startX: number,
  spanW: number,
  pad: Required<DocxCellMargins>,
  isVertical: boolean,
  explicitRowH: number | undefined,
  cb: TableLayoutCallbacks,
  keepLine = false,
): { lines: LayoutLine[]; media: PositionedCellMedia[]; nested: LayoutCell[]; cy: number } {
  const nested: LayoutCell[] = [];
  let cy = pad.top;
  const lines: LayoutLine[] = [];
  const media: PositionedCellMedia[] = [];
  if (cell.vMerge === "continue") return { lines, media, nested, cy };
  const mW = Math.max(12, spanW - pad.left - pad.right);
  const verticalSpace = (explicitRowH ?? 0) - pad.top - pad.bottom;
  const innerW = isVertical ? (verticalSpace > 0 ? Math.max(12, verticalSpace) : 1000) : mW;
  let next = 0;
  const floats = cellFloats(startX + pad.left, mW);
  for (let index = 0; index <= cell.paragraphs.length; index++) {
    while (cell.nestedTables?.[next]?.before === index) {
      const child = cell.nestedTables[next++];
      if (!child) break;
      // Defer page/column translation until the outer row has a final position.
      layoutDocxTable(
        { ...child.table, floating: undefined },
        {
          startX: startX + pad.left,
          contentWidth: mW,
          marginTop: 0,
          bottomLimit: Number.MAX_SAFE_INTEGER,
          getY: () => cy,
          setY: (y) => {
            cy = y;
          },
          newPage: () => {},
          pushCell: (c) => nested.push(c),
          recordLines: (ls) => lines.push(...ls),
          positionMedia: (m) => media.push(m),
          layoutParagraph: cb.layoutParagraph,
          pageSetup: cb.pageSetup,
        },
      );
    }
    const at = { index, last: cell.paragraphs.length, left: startX + pad.left, width: mW };
    cy = placeCellMedia(floats, cell.media ?? [], at, cy, media);
    const para = cell.paragraphs[index];
    if (!para) continue;
    const { x, width } = floats.area(cy);
    // Only plain wrapped text takes the cell back under a picture.
    const plain = !isVertical && !cell.noWrap && !cell.fitText;
    const clearOf = (at: number) => (plain ? floats.clearOf(at) : undefined);
    const laid = layoutCellParagraph(
      para,
      { x, top: cy, width, vertical: isVertical },
      (y, left, room) => {
        const fit = (p: DocxParagraph, at: number, from: number, wide: number) =>
          fitCellParagraph(
            cell,
            p,
            isVertical ? innerW : wide,
            (q, w) =>
              onTableGrid(cb.layoutParagraph(q, from, at, w), cb.pageSetup?.(), q.lineSpacing),
            isVertical || keepLine,
          );
        return rewrapBelow(para, fit(para, y, left, room), y, clearOf, (rest, at) => {
          const free = floats.area(at);
          return fit(rest, at, left + free.x - x, room + free.width - width);
        });
      },
      nested,
      { previous: cell.paragraphs[index - 1], next: cell.paragraphs[index + 1] },
    );
    lines.push(...laid.lines);
    cy = laid.bottom;
  }

  return { lines, media, nested, cy: Math.max(cy, floats.bottom()) };
}

function buildPendingCell(
  cell: DocxTable["rows"][number][number],
  colStart: number,
  startX: number,
  spanW: number,
  cellPad: number,
  rowHeight: DocxTableRowHeight | undefined,
  cb: TableLayoutCallbacks,
): PendingCell {
  // Word's default cell margins are left and right only (#2848).
  const pad = { top: 0, bottom: 0, left: cellPad, right: cellPad, ...cell.margins };
  const isVertical = isVerticalTextDirection(cell.textDirection);
  const content = (keepLine?: boolean) =>
    layoutCellContent(cell, startX, spanW, pad, isVertical, rowHeight?.heightPt, cb, keepLine);
  let laid = content();
  // An exactly tall row would cut wrapped `w:noWrap` text off: its lines stay whole (#3445).
  const cut = rowHeight?.rule === "exact" && laid.cy + pad.bottom > rowHeight.heightPt;
  if (cell.noWrap && cut) laid = content(true);
  const { lines, media, nested, cy } = laid;
  const height = isVertical
    ? Math.max(0, ...lines.map((l) => (l.width || l.height) + pad.top + pad.bottom))
    : cell.vMerge === "continue"
      ? 0
      : cy + pad.bottom;
  return {
    colStart,
    colSpan: cell.colSpan,
    startX,
    spanW,
    shading: cell.shading,
    ...(cell.shadingPattern ? { shadingPattern: cell.shadingPattern } : {}),
    ...(cell.borderColor ? { borderColor: cell.borderColor } : {}),
    ...(cell.borderSizePt !== undefined ? { borderSizePt: cell.borderSizePt } : {}),
    ...(cell.borders !== undefined ? { borders: cell.borders } : {}),
    ...(cell.textDirection ? { textDirection: cell.textDirection } : {}),
    ...(cell.vAlign && !isVertical ? { vAlign: cell.vAlign } : {}),
    ...(cell.vAlign && isVertical ? { acrossShare: cell.vAlign === "center" ? 0.5 : 1 } : {}),
    vMerge: cell.vMerge,
    lines,
    nested,
    media,
    height,
  };
}

function resolveTableOriginX(
  table: DocxTable,
  cb: TableLayoutCallbacks,
  tableWidth: number,
): number {
  if (table.floating) return floatOriginX(table.floating, cb, tableWidth);
  if (table.align === "center") return cb.startX + Math.max(0, (cb.contentWidth - tableWidth) / 2);
  if (table.align === "right") return cb.startX + Math.max(0, cb.contentWidth - tableWidth);
  return cb.startX + (table.indentPt ?? 0);
}

function layoutFlowingTableRows(
  rows: PendingRow[],
  rawHeaderCount: number,
  cellPad: number,
  cb: TableLayoutCallbacks,
  activeVMerge: Map<number, LayoutCell>,
): void {
  const maxPageH = Math.max(22, cb.bottomLimit - cb.marginTop);
  const headerCount = rawHeaderCount > 0 && rawHeaderCount < rows.length ? rawHeaderCount : 0;
  const headerRows = headerCount > 0 ? rows.slice(0, headerCount) : [];
  const headerBlockH = headerRows.reduce((s, r) => s + r.rowHeight, 0);
  const canRepeat = headerRows.length > 0 && headerBlockH > 0 && headerBlockH + 22 <= maxPageH;
  const firstBodyH = rows[headerCount]?.rowHeight ?? 0;
  if (
    headerCount > 0 &&
    headerBlockH + firstBodyH <= maxPageH &&
    cb.getY() > cb.marginTop &&
    cb.getY() + headerBlockH + firstBodyH > cb.bottomLimit
  ) {
    cb.newPage();
  }
  const onPageBreak = (): void => {
    cb.newPage();
    activeVMerge.clear();
    if (canRepeat) emitRepeatedHeaderRows(headerRows, cb);
  };
  const bodyMaxH = canRepeat ? maxPageH - headerBlockH : maxPageH;
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    if (!row) continue;
    const breakCb = rIdx >= headerCount ? onPageBreak : undefined;
    const limitH = rIdx >= headerCount ? bodyMaxH : maxPageH;
    if (row.rowHeight > limitH) emitSplitRow(row, cb, cellPad, activeVMerge, breakCb);
    else emitWholeRow(row, cb, activeVMerge, { onPageBreak: breakCb });
  }
}

export function layoutDocxTable(table: DocxTable, cb: TableLayoutCallbacks): void {
  if (!table.rows.length) return;
  const cellPad = 6;
  const colWidths = widenForNoWrap(
    table,
    computeColWidths(table, cb.contentWidth),
    cb.contentWidth,
    cellPad,
    (paragraph, width) => cb.layoutParagraph(paragraph, 0, 0, width),
  );
  const tableWidth = colWidths.reduce((s, w) => s + w, 0);
  const baseStartX = resolveTableOriginX(table, cb, tableWidth);
  const narrowest = Math.max(0, Math.min(...colWidths) - 1);
  const rows: PendingRow[] = table.rows.map((row, rIdx) => {
    const rh = table.rowHeights?.[rIdx];
    let colIdx = table.rowGridBefore?.[rIdx] ?? 0;
    const own = table.rowSettings?.[rIdx];
    const gap = Math.min(own?.cellSpacing ?? table.cellSpacing ?? 0, narrowest);
    const align = table.floating ? undefined : table.rowAligns?.[rIdx];
    const indentPt = table.floating ? undefined : own?.indentPt;
    const moved = align !== undefined || indentPt !== undefined;
    const rowStartX = moved
      ? resolveTableOriginX(
          { ...table, align: align ?? table.align, indentPt: indentPt ?? table.indentPt },
          cb,
          tableWidth,
        )
      : baseStartX;
    const cells = row.map((cell) => {
      const colStart = colIdx;
      const gridWidth = colWidths.slice(colIdx, colIdx + cell.colSpan).reduce((s, w) => s + w, 0);
      const spanW = gridWidth - gap;
      const offset = colWidths.slice(0, colIdx).reduce((s, w) => s + w, 0);
      // Mirror the full grid cell, then inset half of the gap on either side.
      const startX =
        rowStartX + gap / 2 + (table.bidiVisual ? tableWidth - offset - gridWidth : offset);
      colIdx += cell.colSpan;
      const pending = buildPendingCell(cell, colStart, startX, spanW, cellPad, rh, cb);
      const coordinates = { tableIndex: cb.tableIndex ?? 0, row: rIdx, column: colStart };
      for (const line of pending.lines) line.tableCell = coordinates;
      return pending;
    });
    const minHeight = rh?.heightPt ?? 0;
    const contentH =
      Math.max(0, ...cells.map((c) => c.height)) || (minHeight > 0 ? 0 : EMPTY_ROW_HEIGHT_PT);
    const rowHeight =
      rh?.rule === "exact" && minHeight > 0 ? minHeight : Math.max(contentH, minHeight);
    return { rowHeight: rowHeight + gap, cells, gap, minHeight };
  });
  const isExact = (r: number) => table.rowHeights?.[r]?.rule === "exact";
  spreadMergedHeights(
    rows,
    (cell) => cell.height,
    isExact,
    Math.max(22, cb.bottomLimit - cb.marginTop),
  );
  clipExactRows(rows, isExact);

  const activeVMerge = new Map<number, LayoutCell>();
  if (table.floating) {
    const f = table.floating;
    const totalH = rows.reduce((s, r) => s + r.rowHeight, 0);
    const size = { x: baseStartX, width: tableWidth, height: totalH };
    const taken = f.noOverlap ? (cb.floatRects?.() ?? []) : [];
    const { x, y } = clearOfFloats(floatOriginY(f, cb, totalH), size, taken, cb);
    const floatRect = buildFloatTableRect(x, y, tableWidth, totalH, f);
    let cy = y;
    for (const row of rows) {
      emitWholeRow(row, cb, activeVMerge, { fixedY: cy, fixedShift: x - baseStartX, floatRect });
      cy += row.rowHeight;
    }
    return;
  }

  layoutFlowingTableRows(rows, table.headerRowCount ?? 0, cellPad, cb, activeVMerge);
}
