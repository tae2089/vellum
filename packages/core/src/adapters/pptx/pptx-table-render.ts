import { applyLineDash, resolveLinearGradientFill } from "./pptx-geometry.js";
import { clampPptxTableSpan } from "./pptx-helpers.js";
import {
  buildPptxTableCellTextBox,
  DEFAULT_PPTX_CELL_FONT_SIZE,
  drawPptxTableCellText,
  hasRichPptxTableCell,
  type PptxRichTableCell,
  resolveCellVertAngle,
} from "./pptx-table-cell.js";
import { cellLeft, cellRole, resolvePptxTableGeometry, sumSpan } from "./pptx-table-geometry.js";
import { createPptxTextMeasurer, getPptxSpanMeasurer } from "./pptx-text-render.js";
import type { PptxTable, PptxTableBorderSide, PptxTableCell } from "./pptx-types.js";
import {
  layoutPptxTextBoxLines,
  type PptxLaidOutLine,
  type PptxTextMeasurer,
} from "./pptx-wrap.js";

export { resolvePptxTableGeometry } from "./pptx-table-geometry.js";

interface PptxTablePalette {
  headerFill: string;
  headerText: string;
  bandFill: string;
  defaultFill: string;
  borderColor: string;
}

const BUILTIN_TABLE_PALETTES = new Map<string, PptxTablePalette>([
  // Medium Style 2 - Accent 1
  [
    "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}",
    {
      headerFill: "#2563eb",
      headerText: "#ffffff",
      bandFill: "#dbeafe",
      defaultFill: "#eff6ff",
      borderColor: "#ffffff",
    },
  ],
  // Medium Style 2 - Accent 2
  [
    "{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}",
    {
      headerFill: "#ea580c",
      headerText: "#ffffff",
      bandFill: "#ffedd5",
      defaultFill: "#fff7ed",
      borderColor: "#ffffff",
    },
  ],
  // Medium Style 2 - Accent 3
  [
    "{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}",
    {
      headerFill: "#64748b",
      headerText: "#ffffff",
      bandFill: "#e2e8f0",
      defaultFill: "#f8fafc",
      borderColor: "#ffffff",
    },
  ],
  // Medium Style 2 - Accent 6 (Green)
  [
    "{93296810-A885-4BE3-A3E7-6D5BEEA58F35}",
    {
      headerFill: "#16a34a",
      headerText: "#ffffff",
      bandFill: "#dcfce7",
      defaultFill: "#f0fdf4",
      borderColor: "#ffffff",
    },
  ],
]);

const DEFAULT_TABLE_PALETTE: PptxTablePalette = {
  headerFill: "#dbeafe",
  headerText: "#0f172a",
  bandFill: "#f1f5f9",
  defaultFill: "#ffffff",
  borderColor: "#cbd5e1",
};

/** Resolves a built-in PowerPoint table style GUID palette (#1596). */
export function resolvePptxTablePalette(tableStyleId: string | undefined): PptxTablePalette {
  if (!tableStyleId) return DEFAULT_TABLE_PALETTE;
  return BUILTIN_TABLE_PALETTES.get(tableStyleId.trim().toUpperCase()) ?? DEFAULT_TABLE_PALETTE;
}

function drawCellBorderSide(
  ctx: CanvasRenderingContext2D,
  side: PptxTableBorderSide | null | undefined,
  defaultColor: string,
  defaultWidth: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  if (side === null) return;
  ctx.strokeStyle = side?.color ?? defaultColor;
  ctx.lineWidth = side?.width ?? defaultWidth;
  if (side?.dashStyle) applyLineDash(ctx, side.dashStyle, ctx.lineWidth);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  if (side?.dashStyle) ctx.setLineDash?.([]);
}

function drawCellBorders(
  ctx: CanvasRenderingContext2D,
  cell: PptxTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  fallbackColor: string,
): void {
  if (!cell.borders || typeof ctx.beginPath !== "function") {
    ctx.strokeStyle = cell.borderColor ?? fallbackColor;
    ctx.lineWidth = cell.borderWidth ?? 0.75;
    ctx.strokeRect(x, y, w, h);
    return;
  }
  if (cell.borders.diagonalDown)
    drawCellBorderSide(ctx, cell.borders.diagonalDown, fallbackColor, 0.75, x, y, x + w, y + h);
  if (cell.borders.diagonalUp)
    drawCellBorderSide(ctx, cell.borders.diagonalUp, fallbackColor, 0.75, x, y + h, x + w, y);
  // Use palette fallback (not cell.borderColor) for unspecified sides so single-side borders don't bleed (#1587).
  drawCellBorderSide(ctx, cell.borders.top, fallbackColor, 0.75, x, y, x + w, y);
  drawCellBorderSide(ctx, cell.borders.right, fallbackColor, 0.75, x + w, y, x + w, y + h);
  drawCellBorderSide(ctx, cell.borders.bottom, fallbackColor, 0.75, x, y + h, x + w, y + h);
  drawCellBorderSide(ctx, cell.borders.left, fallbackColor, 0.75, x, y, x, y + h);
}

function drawCellFill(
  ctx: CanvasRenderingContext2D,
  cell: PptxTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  fallback: string | undefined,
  bitmapByPath?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  if (cell.noFill) return;
  const image = cell.fillImagePath ? bitmapByPath?.get(cell.fillImagePath) : undefined;
  if (image) {
    ctx.drawImage(image, x, y, w, h);
    return;
  }
  const fill = cell.fillGradient
    ? resolveLinearGradientFill(ctx, cell.fillGradient, x, y, w, h)
    : (cell.fillColor ?? fallback);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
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
  isBanded: boolean,
  palette: PptxTablePalette,
  fontStack: string,
  useFallbackFill: boolean,
  bitmapByPath?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  const richCell = cell as PptxRichTableCell;
  const hasParas = Boolean(richCell.paragraphs && richCell.paragraphs.length > 0);
  const bold = hasParas ? isHeader : (cell.bold ?? isHeader);
  const fontSize = hasParas
    ? DEFAULT_PPTX_CELL_FONT_SIZE
    : (cell.fontSize ?? DEFAULT_PPTX_CELL_FONT_SIZE);
  const defaultFill = isHeader
    ? palette.headerFill
    : isBanded
      ? palette.bandFill
      : palette.defaultFill;
  drawCellFill(ctx, cell, x, y, w, h, useFallbackFill ? defaultFill : undefined, bitmapByPath);
  drawCellBorders(ctx, cell, x, y, w, h, palette.borderColor);
  const fallbackText = isHeader ? palette.headerText : "#0f172a";
  const textColor = hasParas ? fallbackText : (cell.color ?? fallbackText);
  drawPptxTableCellText(ctx, richCell, x, y, w, h, fontSize, bold, textColor, fontStack);
}

/**
 * Renders a PPTX table applying per-cell fill, independent per-side borders, vertical
 * anchor/text, `firstRow`/`bandRow` table styles, and cell merges (#726, #1587, #1596).
 */
export function drawPptxTable(
  ctx: CanvasRenderingContext2D,
  table: PptxTable,
  fontStack: string,
  bitmapByPath?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(
    table,
    createPptxTextMeasurer(ctx, fontStack),
  );
  const palette = resolvePptxTablePalette(table.tableStyleId);
  if (table.backgroundColor) {
    ctx.fillStyle = table.backgroundColor;
    ctx.fillRect(
      table.x,
      table.y,
      sumSpan(colWs, 0, colWs.length, 60),
      sumSpan(rowHs, 0, rowHs.length, 24),
    );
  }
  // A synthetic palette for unstyled cells must not hide an explicit table background.
  const useFallbackFill = !table.backgroundColor || palette !== DEFAULT_TABLE_PALETTE;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r] ?? [];
    const metaRow = table.cells?.[r];
    for (let c = 0; c < colWs.length; c++) {
      const cell: PptxTableCell = metaRow?.[c] ?? { text: row[c] ?? "" };
      if (cell.hMerge || cell.vMerge) continue;
      const colSpan = clampPptxTableSpan(cell.colSpan, c, colWs.length);
      const rowSpan = clampPptxTableSpan(cell.rowSpan, r, rowHs.length);
      const { isHeader, isBanded } = cellRole(table, r, c, rowSpan, colSpan, colWs.length);
      drawOneTableCell(
        ctx,
        cell,
        cellLeft(table, colXs, c, colSpan),
        rowYs[r] ?? table.y,
        sumSpan(colWs, c, colSpan, 60),
        sumSpan(rowHs, r, rowSpan, 24),
        isHeader,
        isBanded,
        palette,
        fontStack,
        useFallbackFill,
        bitmapByPath,
      );
    }
  }
}

function transformCellLineRect(
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  cx: number,
  cy: number,
  vert: string | undefined,
): { x: number; y: number; w: number; h: number } {
  const angle = resolveCellVertAngle(vert);
  if (angle === 0) return { x: rx, y: ry, w: rw, h: rh };
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let [minX, maxX, minY, maxY] = [
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const [px, py] of [
    [rx, ry],
    [rx + rw, ry],
    [rx, ry + rh],
    [rx + rw, ry + rh],
  ] as const) {
    const tx = cx + (px - cx) * cos - (py - cy) * sin;
    const ty = cy + (px - cx) * sin + (py - cy) * cos;
    minX = Math.min(minX, tx);
    maxX = Math.max(maxX, tx);
    minY = Math.min(minY, ty);
    maxY = Math.max(maxY, ty);
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

function emitCellSpans(
  cell: PptxRichTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  isHeader: boolean,
  measurer: PptxTextMeasurer,
  pushSpan: (
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    fontSize: number,
    line?: PptxLaidOutLine,
  ) => void,
): void {
  const hasParas = Boolean(cell.paragraphs && cell.paragraphs.length > 0);
  const fs = hasParas
    ? DEFAULT_PPTX_CELL_FONT_SIZE
    : (cell.fontSize ?? DEFAULT_PPTX_CELL_FONT_SIZE);
  const bold = hasParas ? isHeader : (cell.bold ?? isHeader);
  const color = hasParas ? "#0f172a" : (cell.color ?? "#0f172a");
  const box = buildPptxTableCellTextBox(cell, x, y, w, h, fs, bold, color);

  const lines = layoutPptxTextBoxLines(box, measurer);
  // Legacy cells without parsed text retain their clamped grid rectangle (#1389).
  if (!hasParas && lines.length <= 1 && !hasRichPptxTableCell(cell)) {
    pushSpan(cell.text, x, y, w, h, cell.fontSize ?? DEFAULT_PPTX_CELL_FONT_SIZE);
    return;
  }
  for (const line of lines) {
    if (!line.text.trim()) continue;
    const r = transformCellLineRect(
      line.x,
      line.y,
      Math.max(1, line.width),
      line.height,
      x + w / 2,
      y + h / 2,
      cell.vert,
    );
    pushSpan(
      line.text,
      r.x,
      r.y,
      r.w,
      r.h,
      Math.max(1, ...line.runs.map((run) => run.fontSize)),
      line,
    );
  }
}

/** Emits searchable/selectable text spans respecting merged PPTX cells, margins, bullets & rich paragraphs (#726, #1389, #1678). */
export function pushPptxTableSpans(
  tbl: PptxTable,
  pushSpan: (
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    fontSize: number,
    row: number,
    column: number,
    line?: PptxLaidOutLine,
  ) => void,
  measurer = getPptxSpanMeasurer(),
): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(tbl, measurer);
  for (let r = 0; r < tbl.rows.length; r++) {
    const row = tbl.rows[r] ?? [];
    const metaRow = tbl.cells?.[r];
    for (let c = 0; c < row.length; c++) {
      const cell: PptxTableCell = metaRow?.[c] ?? { text: row[c] ?? "" };
      if (cell.hMerge || cell.vMerge) continue;
      const colSpan = clampPptxTableSpan(cell.colSpan, c, colWs.length);
      const rowSpan = clampPptxTableSpan(cell.rowSpan, r, rowHs.length);
      const w = sumSpan(colWs, c, colSpan, tbl.width);
      const h = sumSpan(rowHs, r, rowSpan, tbl.height);
      const { isHeader } = cellRole(tbl, r, c, rowSpan, colSpan, colWs.length);
      emitCellSpans(
        cell as PptxRichTableCell,
        cellLeft(tbl, colXs, c, colSpan),
        rowYs[r] ?? tbl.y,
        w,
        h,
        isHeader,
        measurer,
        (text, x, y, w, h, size, line) => pushSpan(text, x, y, w, h, size, r, c, line),
      );
    }
  }
}
