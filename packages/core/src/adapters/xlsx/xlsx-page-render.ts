import { VellumError } from "../../errors.js";
import type { RenderOptions } from "../../types.js";
import { applyCanvasRenderSize, resolveCanvasRenderSize } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { drawXlsxGridCells } from "./xlsx-cell-draw.js";
import { drawXlsxSheetHeaders } from "./xlsx-cell-style-draw.js";
import type { XlsxConditionalStyle } from "./xlsx-cf-eval.js";
import { drawSheetControls, drawSheetSparklines } from "./xlsx-objects.js";
import {
  buildConditionalFillMap,
  computeXlsxOverflowWidth,
  drawSheetCharts,
  drawSheetImages,
  drawSheetShapes,
  prepareSheetImages,
} from "./xlsx-overlays.js";
import { columnExtent, type XlsxColumnWindow } from "./xlsx-page-columns.js";
import { colIndexToLetters } from "./xlsx-parser.js";
import {
  resolveXlsxCellRect,
  XLSX_BANNER_H,
  XLSX_DEFAULT_COL_W,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import type { XlsxSheet } from "./xlsx-types.js";

const cfMapCache = new WeakMap<XlsxSheet, Map<string, XlsxConditionalStyle>>();

function getCachedConditionalFillMap(sheet: XlsxSheet): Map<string, XlsxConditionalStyle> {
  const cached = cfMapCache.get(sheet);
  if (cached) return cached;
  const computed = buildConditionalFillMap(sheet);
  cfMapCache.set(sheet, computed);
  return computed;
}

/** Leaves out the headings of columns that are on another page. */
function columnHeadingLayout(layout: XlsxGridLayout, [start, end]: XlsxColumnWindow) {
  return {
    ...layout,
    colWidths: layout.colWidths.map((w, c) => (c >= start && c < end ? w : 0)),
  };
}

/** Hides cells and drawings of other pages. The last page also shows what lies past the data. */
function clipToColumns(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  window: XlsxColumnWindow,
): void {
  let [left, right] = columnExtent(layout, window);
  if (window[1] >= layout.colWidths.length) {
    if (sheet.rightToLeft) left = 0;
    else right = layout.width;
  }
  ctx.beginPath();
  ctx.rect(left, 0, right - left, layout.height);
  ctx.clip();
}

export async function renderXlsxSheetToCanvas(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  fontFamily?: string,
  media?: Map<string, Uint8Array>,
  bitmapCache: Map<string, ImageBitmap | null> = new Map(),
  onWarning?: (warning: string) => void,
): Promise<void> {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const renderSize = applyCanvasRenderSize(
    canvas,
    resolveCanvasRenderSize(layout.width, layout.height, options.scale, dpr, rotation, "XLSX"),
  );
  if (renderSize.warning) onWarning?.(renderSize.warning);

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new VellumError("RENDER_FAILED", "Failed to acquire 2D canvas context for XLSX sheet.");
  }
  const images = await prepareSheetImages(sheet, layout, media, bitmapCache, onWarning);
  if (OfficeBitmapCache.isDisposed(bitmapCache)) return;
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";
  const cfMap = getCachedConditionalFillMap(sheet);

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(renderSize.effectiveScale, renderSize.effectiveScale);
  ctx.translate(-layout.width / 2, -layout.height / 2);

  const visibleCols = layout.visibleCols;
  drawXlsxSheetHeaders(
    ctx,
    sheet,
    visibleCols ? columnHeadingLayout(layout, visibleCols) : layout,
    fontStack,
    XLSX_BANNER_H,
    renderSize.clamped,
    colIndexToLetters,
  );
  if (visibleCols) clipToColumns(ctx, sheet, layout, visibleCols);
  drawXlsxGridCells(
    ctx,
    sheet,
    layout,
    fontStack,
    cfMap,
    (r, c, m) => resolveXlsxCellRect(layout, r, c, m),
    sheet.defaultColWidth ?? XLSX_DEFAULT_COL_W,
    computeXlsxOverflowWidth,
  );
  drawSheetSparklines(ctx, sheet, layout);
  drawSheetCharts(ctx, sheet, layout);
  drawSheetImages(ctx, images);
  drawSheetShapes(ctx, sheet, layout, fontStack);
  drawSheetControls(ctx, sheet, layout, fontStack);
  ctx.restore();
}
