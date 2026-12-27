import { fillXlsxPattern } from "./xlsx-pattern-fill.js";
import type { XlsxBandStyle, XlsxBorderSide, XlsxCell, XlsxCellBorders } from "./xlsx-types.js";

function borderLineWidth(style: string): number {
  if (style === "thick") return 2.5;
  if (style === "hair") return 0.5;
  if (style.startsWith("medium") || style === "slantdashdot") return 1.75;
  return 1;
}

const linePatterns = new Map<string, number[]>([
  ["dashed", [4, 2]],
  ["mediumdashed", [4, 2]],
  ["dotted", [1.5, 2]],
  ["dashdot", [5, 2, 1, 2]],
  ["dashdotdot", [5, 2, 1, 2, 1, 2]],
  ["mediumdashdot", [7, 3, 2, 3]],
  ["mediumdashdotdot", [7, 3, 2, 3, 2, 3]],
  ["slantdashdot", [8, 3, 2, 3]],
  ["hair", [1, 1]],
]);

function strokeLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

/** Draws a single XLSX border side, rendering `double` as two parallel lines (#1586). */
export function drawBorderSideSegment(
  ctx: CanvasRenderingContext2D,
  side: XlsxBorderSide | undefined,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  if (!side) return;
  ctx.save();
  ctx.strokeStyle = side.color ?? "#0f172a";
  if (side.style === "double") {
    ctx.lineWidth = 0.85;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ox = (-dy / len) * 1.4;
    const oy = (dx / len) * 1.4;
    strokeLine(ctx, x1 + ox, y1 + oy, x2 + ox, y2 + oy);
    strokeLine(ctx, x1 - ox, y1 - oy, x2 - ox, y2 - oy);
    ctx.restore();
    return;
  }
  ctx.lineWidth = borderLineWidth(side.style);
  const pattern = linePatterns.get(side.style);
  if (pattern) ctx.setLineDash?.(pattern);
  if (side.style === "slantdashdot" && ctx.transform) {
    // Shear in the local line direction, so vertical and diagonal sides lean too.
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const dx = (x2 - x1) / length;
    const dy = (y2 - y1) / length;
    ctx.transform(dx, dy, -dy - dx * 0.65, dx - dy * 0.65, x1, y1);
    strokeLine(ctx, 0, 0, length, 0);
  } else strokeLine(ctx, x1, y1, x2, y2);
  ctx.restore();
}

/** Draws diagonalUp / diagonalDown cell borders (#1586). */
export function drawDiagonalBorders(
  ctx: CanvasRenderingContext2D,
  borders: XlsxCellBorders,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (!borders.diagonal) return;
  if (borders.diagonalUp) drawBorderSideSegment(ctx, borders.diagonal, x, y + h, x + w, y);
  if (borders.diagonalDown) drawBorderSideSegment(ctx, borders.diagonal, x, y, x + w, y + h);
}

/** Computes vertical start baseline respecting `top` / `center` / default `bottom` (#1585). */
export function computeVertStartY(
  rect: { y: number; h: number },
  lineCount: number,
  lineH: number,
  vertAlign: XlsxCell["vertAlign"],
): number {
  const blockH = lineCount * lineH;
  if (vertAlign === "top") return rect.y + lineH / 2 + 2;
  if (vertAlign === "center") {
    return rect.y + Math.max(lineH / 2 + 2, (rect.h - blockH) / 2 + lineH / 2);
  }
  // Excel default vertical alignment is bottom.
  return rect.y + Math.max(lineH / 2 + 2, rect.h - blockH + lineH / 2 - 2);
}

/** Computes effective font size & vertical offset for `superscript`/`subscript` and `shrinkToFit` (#1585, #1586). */
export function computeEffectiveTextFont(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  displayValue: string,
  baseFontSize: number,
  availW: number,
  bold: boolean,
  fontStack: string,
): { fontSize: number; font: string; yOffset: number } {
  let fontSize = baseFontSize;
  let yOffset = 0;
  if (cell.fontVertAlign === "superscript") {
    fontSize = Math.max(7, Math.round(baseFontSize * 0.7 * 10) / 10);
    yOffset = -baseFontSize * 0.32;
  } else if (cell.fontVertAlign === "subscript") {
    fontSize = Math.max(7, Math.round(baseFontSize * 0.7 * 10) / 10);
    yOffset = baseFontSize * 0.24;
  }
  const makeFont = (sz: number) =>
    `${cell.italic ? "italic " : ""}${bold ? "700" : "400"} ${sz}px ${fontStack}`;
  let font = makeFont(fontSize);
  ctx.font = font;
  if (cell.shrinkToFit && !cell.wrapText && availW > 8) {
    const measured =
      typeof ctx.measureText === "function"
        ? ctx.measureText(displayValue).width
        : displayValue.length * fontSize * 0.6;
    if (measured > availW) {
      fontSize = Math.max(7, Math.floor(fontSize * (availW / measured) * 10) / 10);
      font = makeFont(fontSize);
      ctx.font = font;
    }
  }
  return { fontSize, font, yOffset };
}

/** Draws rotated (1..180 deg) or vertically stacked (255) cell text (#1585). */
export function drawRotatedXlsxText(
  ctx: CanvasRenderingContext2D,
  text: string,
  rect: { x: number; y: number; w: number; h: number },
  fontSize: number,
  color: string,
  font: string,
  rotation: number,
): boolean {
  if (!rotation || rotation <= 0) return false;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, Math.max(1, rect.w - 2), Math.max(1, rect.h - 2));
  ctx.clip();
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  if (rotation === 255) {
    const chars = Array.from(text);
    const step = Math.ceil(fontSize * 1.15);
    const startY = cy - ((chars.length - 1) * step) / 2;
    for (let i = 0; i < chars.length; i++) {
      ctx.fillText(chars[i] ?? "", cx, startY + i * step);
    }
    ctx.restore();
    return true;
  }
  const rad = rotation <= 90 ? (-rotation * Math.PI) / 180 : ((rotation - 90) * Math.PI) / 180;
  ctx.translate(cx, cy);
  ctx.rotate(rad);
  ctx.fillText(text, 0, 0);
  ctx.restore();
  return true;
}

export interface XlsxHeaderLayout {
  width: number;
  height: number;
  rowStart: number;
  rowEnd: number;
  truncatedCols: boolean;
  rowHeaderW: number;
  colHeaderH: number;
  rowHeaderX: number;
  colXs: number[];
  colWidths: number[];
  rowYs: number[];
  rowHeights: number[];
}

function drawXlsxBanner(
  ctx: CanvasRenderingContext2D,
  sheet: import("./xlsx-types.js").XlsxSheet,
  layout: XlsxHeaderLayout,
  fontStack: string,
  bannerH: number,
  clampedNotice: boolean,
): void {
  ctx.fillStyle = "#eff6ff";
  ctx.fillRect(0, 0, layout.width, bannerH);
  ctx.fillStyle = "#1e3a8a";
  ctx.font = `700 14px ${fontStack}`;
  ctx.textBaseline = "middle";
  const rangeSuffix =
    layout.rowStart > 0 || layout.rowEnd < sheet.rows
      ? ` (rows ${layout.rowStart + 1}-${layout.rowEnd})`
      : "";
  ctx.fillText(`${sheet.name}${rangeSuffix}`, 14, bannerH / 2);

  if (layout.truncatedCols || clampedNotice || sheet.truncatedCells) {
    ctx.fillStyle = "#b45309";
    ctx.font = `600 11px ${fontStack}`;
    ctx.textAlign = "right";
    const msg = sheet.truncatedCells
      ? `일부 셀(${sheet.omittedCellCount ?? 0}개)이 표시 한도로 생략되었습니다`
      : "일부 열/영역이 캔버스 한도로 축약되었습니다";
    ctx.fillText(msg, layout.width - 14, bannerH / 2);
    ctx.textAlign = "left";
  }
}

/** Draws XLSX sheet title banner plus optional column/row headers (#1617, #1732). */
export function drawXlsxSheetHeaders(
  ctx: CanvasRenderingContext2D,
  sheet: import("./xlsx-types.js").XlsxSheet,
  layout: XlsxHeaderLayout,
  fontStack: string,
  bannerH: number,
  clampedNotice: boolean,
  colLabelFn: (c: number) => string,
): void {
  drawXlsxBanner(ctx, sheet, layout, fontStack, bannerH, clampedNotice);
  if (layout.rowHeaderW === 0 && layout.colHeaderH === 0) return;
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(0, bannerH, layout.width, layout.colHeaderH);
  ctx.fillRect(layout.rowHeaderX, bannerH, layout.rowHeaderW, layout.height - bannerH);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.font = `600 11px ${fontStack}`;
  ctx.fillStyle = "#475569";
  ctx.textAlign = "center";

  for (let c = 0; c < layout.colWidths.length; c++) {
    const w = layout.colWidths[c] ?? 0;
    if (w <= 0) continue;
    const x = layout.colXs[c] ?? 0;
    ctx.strokeRect(x, bannerH, w, layout.colHeaderH);
    ctx.fillText(colLabelFn(c), x + w / 2, bannerH + layout.colHeaderH / 2);
  }
  for (let r = 0; r < layout.rowYs.length; r++) {
    const h = layout.rowHeights[r] ?? 0;
    if (h <= 0) continue;
    const y = layout.rowYs[r] ?? 0;
    ctx.strokeRect(layout.rowHeaderX, y, layout.rowHeaderW, h);
    ctx.fillText(
      String(layout.rowStart + r + 1),
      layout.rowHeaderX + layout.rowHeaderW / 2,
      y + h / 2,
    );
  }
  ctx.textAlign = "left";
}

/** Fills a cell background with a gradient, a two-colour pattern or a solid colour (#1695, #1733, #2804). */
export function fillXlsxCellBackground(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  { fill: bg, gradientFill: gradient, patternFill }: XlsxBandStyle,
): void {
  if (patternFill && fillXlsxPattern(ctx, rect, patternFill)) return;
  if (gradient && gradient.stops.length >= 2 && typeof ctx.createLinearGradient === "function") {
    const rad = ((gradient.degree ?? 0) * Math.PI) / 180;
    const dx = Math.cos(rad) * rect.w;
    const dy = Math.sin(rad) * rect.h;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const lg = ctx.createLinearGradient(cx - dx / 2, cy - dy / 2, cx + dx / 2, cy + dy / 2);
    for (const stop of gradient.stops) lg.addColorStop(stop.position, stop.color);
    ctx.fillStyle = lg;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    return;
  }
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }
}

/** Draws a red corner indicator triangle on cells containing legacy comments (#1603). */
export function drawXlsxCommentIndicator(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
): void {
  const s = Math.min(7, Math.max(4, Math.min(rect.w, rect.h) * 0.25));
  ctx.save();
  ctx.fillStyle = "#dc2626";
  ctx.beginPath();
  ctx.moveTo(rect.x + rect.w - s, rect.y);
  ctx.lineTo(rect.x + rect.w, rect.y);
  ctx.lineTo(rect.x + rect.w, rect.y + s);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
