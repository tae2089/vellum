import type { PptxTable, PptxTableCell } from "./pptx-types.js";
import { estimatePptxTextWidth, wrapPptxCellText } from "./pptx-wrap.js";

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
export function resolvePptxTableGeometry(table: PptxTable): {
  colXs: number[];
  colWs: number[];
  rowYs: number[];
  rowHs: number[];
} {
  const rowCount = Math.max(1, table.rows.length);
  const colCount = Math.max(1, ...table.rows.map((r) => r.length), table.colWidths?.length ?? 0);
  const colWs = scaleAxisSizes(table.colWidths, colCount, table.width);
  const rowHs = scaleAxisSizes(table.rowHeights, rowCount, table.height);
  const colXs: number[] = [];
  let cx = table.x;
  for (const w of colWs) {
    colXs.push(cx);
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

function sumSpan(sizes: number[], start: number, span: number, fallback: number): number {
  const count = Math.max(1, span);
  let total = 0;
  for (let i = start; i < start + count; i++) {
    total += sizes[i] ?? fallback;
  }
  return total;
}

function drawStyledCellText(
  ctx: CanvasRenderingContext2D,
  cell: PptxTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  fontSize: number,
  bold: boolean,
  fontStack: string,
): void {
  const innerW = Math.max(12, w - 10);
  const lineH = fontSize * 1.28;
  const wrapped = wrapPptxCellText(cell.text, innerW, fontSize, bold);
  ctx.fillStyle = cell.color ?? "#0f172a";
  ctx.font = `${cell.italic ? "italic " : ""}${bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
  let cy = y + 5;
  for (const line of wrapped) {
    if (cy + fontSize > y + h + 2) break;
    const lineW =
      typeof ctx.measureText === "function"
        ? ctx.measureText(line).width
        : estimatePptxTextWidth(line, fontSize, bold);
    let tx = x + 5;
    if (cell.align === "center") tx += Math.max(0, (innerW - lineW) / 2);
    else if (cell.align === "right") tx += Math.max(0, innerW - lineW);
    ctx.fillText(line, tx, cy);
    cy += lineH;
  }
}

function drawOneTableCell(
  ctx: CanvasRenderingContext2D,
  cell: PptxTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  isHeader: boolean,
  fontStack: string,
): void {
  const bold = cell.bold ?? isHeader;
  const fontSize = cell.fontSize ?? 11;
  ctx.fillStyle = cell.fillColor ?? (isHeader ? "#dbeafe" : "#ffffff");
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = cell.borderColor ?? "#cbd5e1";
  ctx.lineWidth = cell.borderWidth ?? 0.75;
  ctx.strokeRect(x, y, w, h);
  drawStyledCellText(ctx, cell, x, y, w, h, fontSize, bold, fontStack);
}

/**
 * Renders a PPTX table applying per-cell fill, border, font size/color/weight/align,
 * and `gridSpan`/`rowSpan`/`hMerge`/`vMerge` cell merges (#726).
 */
export function drawPptxTable(
  ctx: CanvasRenderingContext2D,
  table: PptxTable,
  fontStack: string,
): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(table);
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r] ?? [];
    const metaRow = table.cells?.[r];
    for (let c = 0; c < colWs.length; c++) {
      const cell: PptxTableCell = metaRow?.[c] ?? { text: row[c] ?? "" };
      if (cell.hMerge || cell.vMerge) continue;
      const w = sumSpan(colWs, c, cell.colSpan ?? 1, 60);
      const h = sumSpan(rowHs, r, cell.rowSpan ?? 1, 24);
      drawOneTableCell(
        ctx,
        cell,
        colXs[c] ?? table.x,
        rowYs[r] ?? table.y,
        w,
        h,
        r === 0,
        fontStack,
      );
    }
  }
}

/** Emits searchable/selectable text spans respecting merged PPTX cells (#726). */
export function pushPptxTableSpans(
  tbl: PptxTable,
  pushSpan: (text: string, x: number, y: number, w: number, h: number, fontSize: number) => void,
): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(tbl);
  for (let r = 0; r < tbl.rows.length; r++) {
    const row = tbl.rows[r] ?? [];
    const metaRow = tbl.cells?.[r];
    for (let c = 0; c < row.length; c++) {
      const cell: PptxTableCell = metaRow?.[c] ?? { text: row[c] ?? "" };
      if (cell.hMerge || cell.vMerge) continue;
      const w = sumSpan(colWs, c, cell.colSpan ?? 1, tbl.width);
      const h = sumSpan(rowHs, r, cell.rowSpan ?? 1, tbl.height);
      pushSpan(cell.text, colXs[c] ?? tbl.x, rowYs[r] ?? tbl.y, w, h, cell.fontSize ?? 11);
    }
  }
}
