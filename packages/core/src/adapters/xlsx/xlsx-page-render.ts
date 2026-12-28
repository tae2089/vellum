import { documentWarnings } from "../../document-warnings.js";
import { VellumError } from "../../errors.js";
import type { PrintCanvasRect } from "../../render-options.js";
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
  resolveAnchorBounds,
} from "./xlsx-overlays.js";
import { prepareXlsxChartPictures } from "./xlsx-page/chart-picture-bitmaps.js";
import {
  drawRepeatedFrozenRowHeadings,
  repeatedFrozenRowsLayout,
} from "./xlsx-page/frozen-pane.js";
import { drawXlsxHeaderFooter } from "./xlsx-page/header-footer-draw.js";
import { prepareHeaderFooterPictures } from "./xlsx-page/header-footer-images.js";
import type { XlsxPaperLayout, XlsxPrintRows } from "./xlsx-page/print-pagination.js";
import { prepareShapeBulletBitmaps } from "./xlsx-page/shape-bullets.js";
import { paintSheetBackground, prepareSheetBackground } from "./xlsx-page/sheet-background.js";
import { xlsxViewerFontStack } from "./xlsx-page/viewer-font-stack.js";
import { columnExtent, type XlsxColumnWindow } from "./xlsx-page-columns.js";
import { colIndexToLetters } from "./xlsx-parser.js";
import {
  buildXlsxPrintPage,
  drawXlsxPrintHeadings,
  enterXlsxPrintPane,
  type XlsxPrintPage,
} from "./xlsx-print-page.js";
import {
  resolveXlsxCellRect,
  XLSX_BANNER_H,
  XLSX_DEFAULT_COL_W,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import type { XlsxSheet } from "./xlsx-types.js";

const cfMapCache = new WeakMap<XlsxSheet, Map<string, XlsxConditionalStyle>>();

export function getCachedConditionalFillMap(sheet: XlsxSheet): Map<string, XlsxConditionalStyle> {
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

type DrawPart = (
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  drawings: boolean,
  rows?: XlsxPrintRows,
) => void;

function cellRows(layout: XlsxGridLayout, rows?: XlsxPrintRows) {
  if (!rows || (rows[0] === layout.rowStart && rows[1] === layout.rowEnd)) return layout;
  const [start, end] = rows;
  let rowStart = start;
  for (const merge of layout.mergeByOrigin.values()) {
    if (merge.startRow < start && merge.endRow >= start) {
      rowStart = Math.min(rowStart, Math.max(merge.startRow, layout.rowStart));
    }
  }
  return {
    ...layout,
    rowStart,
    rowYs: layout.rowYs.slice(rowStart - layout.rowStart, end - layout.rowStart),
  };
}

/** Draws a page as it goes on paper. */
function drawPrintPage(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  page: XlsxPrintPage,
  fontStack: string,
  drawPart: DrawPart,
): void {
  const printed = { ...sheet, showGridLines: Boolean(sheet.printSettings?.gridLines) };
  for (const pane of page.panes) {
    ctx.save();
    enterXlsxPrintPane(ctx, pane);
    drawPart(printed, pane.layout, pane.drawings, pane.rows);
    ctx.restore();
  }
  drawXlsxPrintHeadings(ctx, page, fontStack, colIndexToLetters);
}

function drawScreenPage(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
  clamped: boolean,
  drawPart: DrawPart,
): void {
  const visibleCols = layout.visibleCols;
  const heading = visibleCols ? columnHeadingLayout(layout, visibleCols) : layout;
  drawXlsxSheetHeaders(ctx, sheet, heading, fontStack, XLSX_BANNER_H, clamped, colIndexToLetters);
  const frozenRows = repeatedFrozenRowsLayout(layout);
  if (frozenRows) drawRepeatedFrozenRowHeadings(ctx, sheet, frozenRows, fontStack);
  if (visibleCols) clipToColumns(ctx, sheet, layout, visibleCols);
  if (frozenRows) drawPart(sheet, frozenRows, false);
  drawPart(sheet, layout, true);
}

/** Tells the caller where the screen page lies on the printed canvas, for marks placed on it. */
function reportPageArea(
  options: RenderOptions,
  canvas: HTMLCanvasElement,
  page: XlsxPrintPage,
  layout: XlsxGridLayout,
  scale: number,
): void {
  const body = page.panes[0];
  if (!body || !options.print?.onPageArea) return;
  const turns = ((((options.rotation ?? 0) / 90) % 4) + 4) % 4;
  const project = (x: number, y: number, w: number, h: number): PrintCanvasRect => {
    const k = page.contentScale;
    let cx = ((x + body.dx + w / 2) * k + page.contentArea.x - page.width / 2) * scale;
    let cy = ((y + body.dy + h / 2) * k + page.contentArea.y - page.height / 2) * scale;
    for (let i = 0; i < turns; i++) [cx, cy] = [-cy, cx];
    const [width, height] =
      turns % 2 ? [h * k * scale, w * k * scale] : [w * k * scale, h * k * scale];
    return {
      x: canvas.width / 2 + cx - width / 2,
      y: canvas.height / 2 + cy - height / 2,
      width,
      height,
    };
  };
  const area = project(0, 0, layout.width, layout.height);
  if (!body.rows) {
    options.print.onPageArea(area);
    return;
  }
  const { x, y, w, h } = body.clip;
  const left = Math.max(x, -body.dx);
  const top = Math.max(y, -body.dy);
  const right = Math.min(x + w, page.contentArea.w / page.contentScale - body.dx);
  const bottom = Math.min(y + h, page.contentArea.h / page.contentScale - body.dy);
  options.print.onPageArea({
    ...area,
    clip: project(left, top, Math.max(0, right - left), Math.max(0, bottom - top)),
  });
}

function paperHeaderFooter(sheet: XlsxSheet, paper?: XlsxPaperLayout, printPage?: XlsxPrintPage) {
  if (!paper?.numbering || !printPage) return undefined;
  return sheet.printSettings?.headerFooter;
}

function drawPaperHeaderFooter(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  paper: XlsxPaperLayout | undefined,
  fontStack: string,
  bitmaps?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  const saved = sheet.printSettings?.headerFooter;
  if (!saved || !paper?.numbering) return;
  const { x, w } = paper.contentArea;
  const page = {
    width: paper.width,
    height: paper.height,
    left: x,
    right: x + w,
    scale: paper.contentScale,
  };
  drawXlsxHeaderFooter(ctx, saved, paper.numbering, page, fontStack, bitmaps);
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
  paper?: XlsxPaperLayout,
): Promise<void> {
  const printPage = options.print ? buildXlsxPrintPage(sheet, layout, paper) : undefined;
  const { width, height } = printPage ?? layout;
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const renderSize = applyCanvasRenderSize(
    canvas,
    resolveCanvasRenderSize(width, height, options.scale, dpr, rotation, "XLSX"),
  );
  if (renderSize.warning) onWarning?.(documentWarnings.xlsxCanvasClamped);
  if (printPage && !sheet.chartSheet) {
    reportPageArea(options, canvas, printPage, layout, renderSize.effectiveScale);
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new VellumError("RENDER_FAILED", "Failed to acquire 2D canvas context for XLSX sheet.");
  }
  const images = await prepareSheetImages(sheet, layout, media, bitmapCache, onWarning);
  const background = options.print
    ? null
    : await prepareSheetBackground(sheet.backgroundPicture, media, bitmapCache, images, onWarning);
  const bullets = await prepareShapeBulletBitmaps(
    sheet.shapes,
    (shape) => Boolean(resolveAnchorBounds(shape, layout, 24, 18)),
    media,
    bitmapCache,
    onWarning,
  );
  const headerPictures = await prepareHeaderFooterPictures(
    paperHeaderFooter(sheet, paper, printPage),
    media,
    bitmapCache,
    onWarning,
  );
  const chartPictures = await prepareXlsxChartPictures(
    sheet,
    layout,
    media,
    bitmapCache,
    onWarning,
  );
  if (OfficeBitmapCache.isDisposed(bitmapCache)) return;
  const fontStack = xlsxViewerFontStack(fontFamily);
  const cfMap = getCachedConditionalFillMap(sheet);

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(renderSize.effectiveScale, renderSize.effectiveScale);
  ctx.translate(-width / 2, -height / 2);
  paintSheetBackground(ctx, background, layout, Boolean(sheet.rightToLeft), onWarning);
  drawPaperHeaderFooter(ctx, sheet, paper, fontStack, headerPictures);
  if (printPage) {
    const { x, y, w, h } = printPage.contentArea;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x, y);
    ctx.scale(printPage.contentScale, printPage.contentScale);
  }

  const drawPart: DrawPart = (part, grid, drawings, rows) => {
    drawXlsxGridCells(
      ctx,
      part,
      cellRows(grid, rows),
      fontStack,
      cfMap,
      (r, c, m) => resolveXlsxCellRect(grid, r, c, m),
      part.defaultColWidth ?? XLSX_DEFAULT_COL_W,
      computeXlsxOverflowWidth,
    );
    if (!drawings) return;
    drawSheetImages(ctx, images, true);
    drawSheetSparklines(ctx, part, grid);
    drawSheetCharts(ctx, part, grid, undefined, options.locale, chartPictures);
    drawSheetImages(ctx, images);
    drawSheetShapes(ctx, part, grid, fontStack, bullets);
    drawSheetControls(ctx, part, grid, fontStack);
  };
  if (sheet.chartSheet) {
    const { w, h } = printPage?.contentArea ?? { w: width, h: height };
    const k = printPage?.contentScale ?? 1;
    drawSheetCharts(
      ctx,
      sheet,
      layout,
      { x: 0, y: 0, width: w / k, height: h / k },
      options.locale,
      chartPictures,
    );
  } else if (printPage) drawPrintPage(ctx, sheet, printPage, fontStack, drawPart);
  else drawScreenPage(ctx, sheet, layout, fontStack, renderSize.clamped, drawPart);
  ctx.restore();
}
