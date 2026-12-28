import { resolvePatternFillStyle } from "./pptx-color-utils.js";
import { resolveLinearGradientFill } from "./pptx-geometry.js";
import { clampPptxTableSpan } from "./pptx-helpers.js";
import { paintPictureBrush } from "./pptx-shape/picture-paint.js";
import { type CellEdgeRole, drawCellBorders, getEdgeRole } from "./pptx-shape/table-borders.js";
import {
  DEFAULT_TABLE_PALETTE,
  NO_STYLE,
  type PptxTablePalette,
  resolvePptxTablePalette,
} from "./pptx-shape/table-styles.js";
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
import type { PptxTable, PptxTableCell } from "./pptx-types.js";
import {
  layoutPptxTextBoxLines,
  type PptxLaidOutLine,
  type PptxTextMeasurer,
} from "./pptx-wrap.js";

export { resolvePptxTableGeometry } from "./pptx-table-geometry.js";

export { resolvePptxTablePalette };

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

function emphasizedFill(palette: PptxTablePalette, role: CellEdgeRole): string | undefined {
  if (role.firstRow) return palette.headerFill;
  if (role.lastRow) return palette.footerFill;
  if (role.firstCol || role.lastCol) return palette.columnFill;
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
  role: CellEdgeRole,
  bitmapByPath?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  const richCell = cell as PptxRichTableCell;
  const hasParas = Boolean(richCell.paragraphs && richCell.paragraphs.length > 0);
  const defaultBold = isHeader && palette.headerBold !== false;
  const bold = hasParas ? defaultBold : (cell.bold ?? defaultBold);
  const fontSize = hasParas
    ? DEFAULT_PPTX_CELL_FONT_SIZE
    : (cell.fontSize ?? DEFAULT_PPTX_CELL_FONT_SIZE);
  const defaultFill = isHeader
    ? palette.headerFill
    : isBanded
      ? palette.bandFill
      : palette.defaultFill;
  const roleFill = emphasizedFill(palette, role) ?? defaultFill;
  drawCellFill(ctx, cell, x, y, w, h, useFallbackFill ? roleFill : undefined, bitmapByPath);
  drawCellBorders(ctx, cell, x, y, w, h, palette, role);
  const fallbackText = isHeader ? palette.headerText : (palette.bodyText ?? "#0f172a");
  const textColor = hasParas ? fallbackText : (cell.color ?? fallbackText);
  drawPptxTableCellText(ctx, richCell, x, y, w, h, fontSize, bold, textColor, fontStack);
}

/**
 * Renders a PPTX table applying per-cell fill, independent per-side borders, vertical
 * anchor/text, `firstRow`/`bandRow` table styles, and cell merges (#726, #1587, #1596).
 */
function paintTableBackground(
  ctx: CanvasRenderingContext2D,
  table: PptxTable,
  width: number,
  height: number,
  fallback: string | undefined,
  bitmaps?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  const { x, y, backgroundImage, backgroundGradient, backgroundPattern, backgroundColor } = table;
  const bounds = { x, y, width, height };
  if (backgroundImage && paintPictureBrush(ctx, backgroundImage, bounds, bitmaps)) return;
  const background = backgroundGradient
    ? resolveLinearGradientFill(ctx, backgroundGradient, x, y, width, height)
    : backgroundPattern
      ? resolvePatternFillStyle(ctx, backgroundPattern, backgroundPattern.bgColor)
      : (backgroundColor ?? fallback);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(x, y, width, height);
  }
}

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
  const palette = table.customStyle
    ? NO_STYLE
    : (table.tableStylePalette ??
      resolvePptxTablePalette(table.tableStyleId, table.tableStyleAccent));
  const width = sumSpan(colWs, 0, colWs.length, 60);
  const height = sumSpan(rowHs, 0, rowHs.length, 24);
  paintTableBackground(ctx, table, width, height, palette.tableFill, bitmapByPath);
  // A synthetic palette for unstyled cells must not hide an explicit table background.
  const explicit = [
    table.backgroundColor,
    table.backgroundGradient,
    table.backgroundImage,
    table.backgroundPattern,
  ].some(Boolean);
  const useFallbackFill = !explicit || palette !== DEFAULT_TABLE_PALETTE;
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
        getEdgeRole(table, r, c, rowSpan, colSpan, colWs.length),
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
