import { clampPptxTableSpan } from "./pptx-helpers.js";
import {
  buildPptxTableCellTextBox,
  DEFAULT_PPTX_CELL_FONT_SIZE,
  type PptxRichTableCell,
  resolveCellVertAngle,
} from "./pptx-table-cell.js";
import { getPptxSpanMeasurer } from "./pptx-text-render.js";
import type { PptxTable } from "./pptx-types.js";
import { layoutPptxTextBoxLines, type PptxTextMeasurer } from "./pptx-wrap.js";

export function cellRole(
  table: PptxTable,
  r: number,
  c: number,
  rows: number,
  cols: number,
  columnCount: number,
) {
  const isHeader = Boolean(
    (table.firstRow && r === 0) ||
      (table.lastRow && r + rows === table.rows.length) ||
      (table.firstCol && c === 0) ||
      (table.lastCol && c + cols === columnCount),
  );
  const rowBand = table.bandRow && (r - (table.firstRow ? 1 : 0)) % 2 === 1;
  const colBand = table.bandCol && (c - (table.firstCol ? 1 : 0)) % 2 === 1;
  return { isHeader, isBanded: !isHeader && Boolean(rowBand || colBand) };
}

function minimumHeight(
  cell: PptxRichTableCell,
  width: number,
  header: boolean,
  measure: PptxTextMeasurer,
) {
  if (!cell.text || resolveCellVertAngle(cell.vert) !== 0) return 0;
  const hasParas = Boolean(cell.paragraphs?.length);
  const bold = hasParas ? header : (cell.bold ?? header);
  const size = hasParas
    ? DEFAULT_PPTX_CELL_FONT_SIZE
    : (cell.fontSize ?? DEFAULT_PPTX_CELL_FONT_SIZE);
  const box = buildPptxTableCellTextBox(cell, 0, 0, width, 0, size, bold, "#000000");
  box.anchor = "t";
  const last = layoutPptxTextBoxLines(box, measure).at(-1);
  return last ? last.y + last.height + (box.insets?.bottom ?? 0) : 0;
}

// A merged cell may need the combined height of several rows. Allocate
// only the deficit to its last row, preserving all earlier row positions.
function expandRows(
  table: PptxTable,
  widths: number[],
  heights: number[],
  measure: PptxTextMeasurer,
) {
  table.rows.forEach((row, r) => {
    heights[r] = Math.max(heights[r] ?? 0, table.rowHeights?.[r] ?? 0);
    row.forEach((text, c) => {
      const cell = table.cells?.[r]?.[c] ?? { text };
      if (cell.hMerge || cell.vMerge) return;
      const cols = clampPptxTableSpan(cell.colSpan, c, widths.length);
      const rows = clampPptxTableSpan(cell.rowSpan, r, heights.length);
      const width = sumSpan(widths, c, cols, table.width);
      const required = minimumHeight(
        cell,
        width,
        cellRole(table, r, c, rows, cols, widths.length).isHeader,
        measure,
      );
      const extra = required - sumSpan(heights, r, rows, 0);
      const end = r + rows - 1;
      if (extra > 0) heights[end] = (heights[end] ?? 0) + extra;
    });
  });
}

function scaleAxisSizes(raw: number[] | undefined, count: number, total: number): number[] {
  if (raw && raw.length >= count) {
    const slice = raw.slice(0, count).map((v) => Math.max(0, v));
    const sum = slice.reduce((a, b) => a + b, 0);
    if (sum > 0) return slice.map((v) => (v / sum) * total);
  }
  const even = total / Math.max(1, count);
  return Array.from({ length: Math.max(1, count) }, () => even);
}

/** Computes exact column X/width and row Y/height coordinates respecting `a:gridCol` and `a:tr/@h`. */
export function resolvePptxTableGeometry(
  table: PptxTable,
  measure = getPptxSpanMeasurer(),
): {
  colXs: number[];
  colWs: number[];
  rowYs: number[];
  rowHs: number[];
} {
  const rowCount = Math.max(1, table.rows.length);
  const colCount = Math.max(1, ...table.rows.map((r) => r.length), table.colWidths?.length ?? 0);
  const colWs = scaleAxisSizes(table.colWidths, colCount, table.width);
  const rowHs = scaleAxisSizes(table.rowHeights, rowCount, table.height);
  expandRows(table, colWs, rowHs, measure);
  const colXs: number[] = [];
  let cx = table.x;
  for (const w of colWs) {
    colXs.push(table.rtl ? table.x + table.width - (cx - table.x) - w : cx);
    cx += w;
  }
  const rowYs: number[] = [];
  let ry = table.y;
  for (const h of rowHs) {
    rowYs.push(ry);
    ry += h;
  }
  return { colXs, colWs, rowYs, rowHs };
}

export function sumSpan(sizes: number[], start: number, span: number, fallback: number): number {
  const end = Math.min(sizes.length, start + Math.max(1, span));
  let total = 0;
  for (let i = start; i < end; i++) {
    total += sizes[i] ?? fallback;
  }
  return total;
}

// Spans extend toward the left in a right-to-left table.
export function cellLeft(table: PptxTable, colXs: number[], column: number, colSpan: number) {
  return colXs[table.rtl ? column + colSpan - 1 : column] ?? table.x;
}
