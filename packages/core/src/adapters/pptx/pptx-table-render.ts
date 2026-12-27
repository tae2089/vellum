import { clampPptxTableSpan } from "./pptx-helpers.js";
import type { PptxTable, PptxTableBorderSide, PptxTableCell } from "./pptx-types.js";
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
  const end = Math.min(sizes.length, start + Math.max(1, span));
  let total = 0;
  for (let i = start; i < end; i++) {
    total += sizes[i] ?? fallback;
  }
  return total;
}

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
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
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
  // Use palette fallback (not cell.borderColor) for unspecified sides so single-side borders don't bleed (#1587).
  drawCellBorderSide(ctx, cell.borders.top, fallbackColor, 0.75, x, y, x + w, y);
  drawCellBorderSide(ctx, cell.borders.right, fallbackColor, 0.75, x + w, y, x + w, y + h);
  drawCellBorderSide(ctx, cell.borders.bottom, fallbackColor, 0.75, x, y + h, x + w, y + h);
  drawCellBorderSide(ctx, cell.borders.left, fallbackColor, 0.75, x, y, x, y + h);
}

function resolveCellVertAngle(vert: string | undefined): number {
  if (vert === "vert" || vert === "eaVert" || vert === "mongolianVert") return Math.PI / 2;
  if (vert === "vert270") return -Math.PI / 2;
  return 0;
}

function computeCellTextFrame(
  cell: PptxTableCell,
  x: number,
  y: number,
  w: number,
  h: number,
  fontSize: number,
  bold: boolean,
) {
  const angle = resolveCellVertAngle(cell.vert);
  const layW = angle !== 0 ? h : w;
  const layH = angle !== 0 ? w : h;
  const ox = angle !== 0 ? x + (w - layW) / 2 : x;
  const oy = angle !== 0 ? y + (h - layH) / 2 : y;
  const innerW = Math.max(12, layW - 10);
  const lineH = fontSize * 1.28;
  const wrapped = wrapPptxCellText(cell.text, innerW, fontSize, bold);
  const totalH = wrapped.length * lineH;
  const startY =
    cell.anchor === "ctr"
      ? oy + Math.max(4, (layH - totalH) / 2)
      : cell.anchor === "b"
        ? oy + Math.max(4, layH - totalH - 4)
        : oy + 5;
  return { angle, ox, oy, layH, innerW, lineH, wrapped, startY };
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
  textColor: string,
  fontStack: string,
): void {
  const f = computeCellTextFrame(cell, x, y, w, h, fontSize, bold);
  const rotated = f.angle !== 0 && typeof ctx.save === "function";
  if (rotated) {
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(f.angle);
    ctx.translate(-(x + w / 2), -(y + h / 2));
  }
  ctx.fillStyle = textColor;
  ctx.font = `${cell.italic ? "italic " : ""}${bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
  let cy = f.startY;
  for (const line of f.wrapped) {
    if (cy + fontSize > f.oy + f.layH + 2) break;
    const lineW =
      typeof ctx.measureText === "function"
        ? ctx.measureText(line).width
        : estimatePptxTextWidth(line, fontSize, bold);
    let tx = f.ox + 5;
    if (cell.align === "center") tx += Math.max(0, (f.innerW - lineW) / 2);
    else if (cell.align === "right") tx += Math.max(0, f.innerW - lineW);
    ctx.fillText(line, tx, cy);
    cy += f.lineH;
  }
  if (rotated) ctx.restore();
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
): void {
  const bold = cell.bold ?? isHeader;
  const fontSize = cell.fontSize ?? 11;
  const defaultFill = isHeader
    ? palette.headerFill
    : isBanded
      ? palette.bandFill
      : palette.defaultFill;
  ctx.fillStyle = cell.fillColor ?? defaultFill;
  ctx.fillRect(x, y, w, h);
  drawCellBorders(ctx, cell, x, y, w, h, palette.borderColor);
  const textColor = cell.color ?? (isHeader ? palette.headerText : "#0f172a");
  drawStyledCellText(ctx, cell, x, y, w, h, fontSize, bold, textColor, fontStack);
}

function resolveRowRole(
  r: number,
  useFirstRow: boolean,
  useBandRow: boolean,
): { isHeader: boolean; isBanded: boolean } {
  return {
    isHeader: useFirstRow && r === 0,
    isBanded: useBandRow && (useFirstRow ? r > 0 && r % 2 === 0 : r % 2 === 1),
  };
}

/**
 * Renders a PPTX table applying per-cell fill, independent per-side borders, vertical
 * anchor/text, `firstRow`/`bandRow` table styles, and cell merges (#726, #1587, #1596).
 */
export function drawPptxTable(
  ctx: CanvasRenderingContext2D,
  table: PptxTable,
  fontStack: string,
): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(table);
  const palette = resolvePptxTablePalette(table.tableStyleId);
  const useFirstRow = Boolean(table.firstRow);
  const useBandRow = Boolean(table.bandRow);
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r] ?? [];
    const metaRow = table.cells?.[r];
    const { isHeader, isBanded } = resolveRowRole(r, useFirstRow, useBandRow);
    for (let c = 0; c < colWs.length; c++) {
      const cell: PptxTableCell = metaRow?.[c] ?? { text: row[c] ?? "" };
      if (cell.hMerge || cell.vMerge) continue;
      const colSpan = clampPptxTableSpan(cell.colSpan, c, colWs.length);
      const rowSpan = clampPptxTableSpan(cell.rowSpan, r, rowHs.length);
      drawOneTableCell(
        ctx,
        cell,
        colXs[c] ?? table.x,
        rowYs[r] ?? table.y,
        sumSpan(colWs, c, colSpan, 60),
        sumSpan(rowHs, r, rowSpan, 24),
        isHeader,
        isBanded,
        palette,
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
      const colSpan = clampPptxTableSpan(cell.colSpan, c, colWs.length);
      const rowSpan = clampPptxTableSpan(cell.rowSpan, r, rowHs.length);
      const w = sumSpan(colWs, c, colSpan, tbl.width);
      const h = sumSpan(rowHs, r, rowSpan, tbl.height);
      pushSpan(cell.text, colXs[c] ?? tbl.x, rowYs[r] ?? tbl.y, w, h, cell.fontSize ?? 11);
    }
  }
}
