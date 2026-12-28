import { applyLineDash } from "../pptx-geometry.js";
import type { PptxTable, PptxTableBorderSide, PptxTableCell } from "../pptx-types.js";
import type { PptxTablePalette } from "./table-styles.js";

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
  const color = side?.color ?? defaultColor;
  if (!color) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = side?.width ?? defaultWidth;
  if (side?.dashStyle) applyLineDash(ctx, side.dashStyle, ctx.lineWidth);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  if (side?.dashStyle) ctx.setLineDash?.([]);
}

export interface CellEdgeRole {
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
  firstRow: boolean;
  lastRow: boolean;
  firstCol: boolean;
  lastCol: boolean;
}

function paletteEdges(palette: PptxTablePalette, role: CellEdgeRole) {
  const { borderMode: mode, borderColor: color } = palette;
  if (!mode || mode === "grid") return { top: color, right: color, bottom: color, left: color };
  const outline = mode === "outline" || mode === "row-grid";
  const rows = mode === "row-grid";
  const horizontal = mode === "horizontal-outline" || outline;
  return {
    top: horizontal && (rows || role.top) ? color : "",
    right: outline && role.right ? color : "",
    bottom: horizontal && (rows || role.bottom) ? color : "",
    left: outline && role.left ? color : "",
  };
}

function useStrokeRect(
  ctx: CanvasRenderingContext2D,
  cell: PptxTableCell,
  palette: PptxTablePalette,
): boolean {
  const { borderMode, headerRule, footerRule, columnRule } = palette;
  return (
    typeof ctx.beginPath !== "function" ||
    (!cell.borders &&
      !headerRule &&
      !footerRule &&
      !columnRule &&
      (!borderMode || borderMode === "grid"))
  );
}

export function drawCellBorders(
  ctx: CanvasRenderingContext2D,
  cell: PptxTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: PptxTablePalette,
  role: CellEdgeRole,
): void {
  const { borderColor: fallbackColor } = palette;
  if (useStrokeRect(ctx, cell, palette)) {
    const color = cell.borderColor ?? fallbackColor;
    if (!color) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = cell.borderWidth ?? 0.75;
    ctx.strokeRect(x, y, w, h);
    return;
  }
  const borders = cell.borders ?? {};
  if (borders.diagonalDown)
    drawCellBorderSide(ctx, borders.diagonalDown, fallbackColor, 0.75, x, y, x + w, y + h);
  if (borders.diagonalUp)
    drawCellBorderSide(ctx, borders.diagonalUp, fallbackColor, 0.75, x, y + h, x + w, y);
  // Use palette fallback (not cell.borderColor) for unspecified sides so single-side borders don't bleed (#1587).
  const edges = paletteEdges(palette, role);
  drawCellBorderSide(
    ctx,
    borders.top,
    (role.lastRow ? palette.footerRule : undefined) ?? edges.top,
    0.75,
    x,
    y,
    x + w,
    y,
  );
  drawCellBorderSide(
    ctx,
    borders.right,
    (role.firstCol ? palette.columnRule : undefined) ?? edges.right,
    0.75,
    x + w,
    y,
    x + w,
    y + h,
  );
  drawCellBorderSide(
    ctx,
    borders.bottom,
    (role.firstRow ? palette.headerRule : undefined) ?? edges.bottom,
    0.75,
    x,
    y + h,
    x + w,
    y + h,
  );
  drawCellBorderSide(
    ctx,
    borders.left,
    (role.lastCol ? palette.columnRule : undefined) ?? edges.left,
    0.75,
    x,
    y,
    x,
    y + h,
  );
}

export function getEdgeRole(
  table: PptxTable,
  row: number,
  col: number,
  rowSpan: number,
  colSpan: number,
  columnCount: number,
): CellEdgeRole {
  const top = row === 0;
  const left = col === 0;
  const bottom = row + rowSpan === table.rows.length;
  const right = col + colSpan === columnCount;
  return {
    top,
    right,
    bottom,
    left,
    firstRow: top && Boolean(table.firstRow),
    lastRow: bottom && Boolean(table.lastRow),
    firstCol: left && Boolean(table.firstCol),
    lastCol: right && Boolean(table.lastCol),
  };
}
