import { documentWarnings } from "../../document-warnings.js";
import type { VellumLocale } from "../../i18n.js";
import type { PageLink, TextSpan } from "../../types.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { withChartPictures } from "../office-chart/extras/index.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImagesBatch, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import {
  type PictureBounds,
  type PictureStyle,
  paintPicture,
  pictureLinkBounds,
} from "../office-picture.js";
import { registerSearchWidths, runOffsets } from "../office-search-widths.js";
import { getPptxSpanMeasurer, transformPptxLineRect } from "../pptx/pptx-text-render.js";
import { buildConditionalFillMap, type XlsxConditionalStyle } from "./xlsx-cf-eval.js";
import { containInCellImage, placeInCellImages } from "./xlsx-page/in-cell-images.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import { paintShape, positionShapeRuns } from "./xlsx-shape.js";
import type { XlsxSheet, XlsxSheetShape } from "./xlsx-types.js";

export { buildConditionalFillMap, type XlsxConditionalStyle };

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16) || 0,
    Number.parseInt(clean.slice(2, 4), 16) || 0,
    Number.parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

/** Picks a readable foreground color against dark backgrounds when font color is omitted. (#580) */
export function resolveContrastingTextColor(
  cellColor: string | undefined,
  bgColor: string | undefined,
): string {
  if (cellColor) return cellColor;
  if (!bgColor || !/^#[0-9a-fA-F]{6}$/.test(bgColor)) return "#0f172a";
  const [r, g, b] = parseHexRgb(bgColor);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum < 0.35 ? "#ffffff" : "#0f172a";
}

function resolveTwoCellSize(
  anchor: {
    toCol: number;
    toRow: number;
    toColOffPx?: number;
    toRowOffPx?: number;
    widthPx?: number;
    heightPx?: number;
  },
  layout: XlsxGridLayout,
  baseColX: number,
  fromW: number,
  offX: number,
  x: number,
  y: number,
  minW: number,
  minH: number,
): { x: number; y: number; width: number; height: number } {
  if (anchor.widthPx && anchor.heightPx) {
    const rtl = layout.colXs.length >= 2 && (layout.colXs[0] ?? 0) > (layout.colXs[1] ?? 0);
    const width = Math.max(minW, anchor.widthPx);
    return {
      x: rtl ? baseColX + fromW - width - offX : x,
      y,
      width,
      height: Math.max(minH, anchor.heightPx),
    };
  }
  const toC = Math.min(anchor.toCol, Math.max(0, layout.colXs.length - 1));
  const toR = Math.min(layout.rowYs.length - 1, anchor.toRow - layout.rowStart);
  const toEdgeX =
    anchor.toColOffPx !== undefined
      ? (layout.colXs[toC] ?? baseColX) + anchor.toColOffPx
      : (layout.colXs[toC] ?? baseColX + 104) + (layout.colWidths[toC] ?? 0);
  const endY =
    anchor.toRowOffPx !== undefined
      ? (layout.rowYs[toR] ?? y) + anchor.toRowOffPx
      : (layout.rowYs[toR] ?? y + 26) + (layout.rowHeights[toR] ?? 0);
  return {
    x: Math.min(x, toEdgeX),
    y,
    width: Math.max(anchor.toColOffPx === undefined ? minW : 1, Math.abs(toEdgeX - x)),
    height: Math.max(anchor.toRowOffPx === undefined ? minH : 1, endY - y),
  };
}

type DrawingAnchor = Pick<
  XlsxSheetShape,
  | "fromCol"
  | "fromRow"
  | "toCol"
  | "toRow"
  | "fromColOffPx"
  | "fromRowOffPx"
  | "toColOffPx"
  | "toRowOffPx"
  | "widthPx"
  | "heightPx"
  | "absX"
  | "absY"
  | "anchorRegion"
>;

function resolveWorksheetAnchorBounds(
  anchor: DrawingAnchor,
  layout: XlsxGridLayout,
  minW: number,
  minH: number,
): { x: number; y: number; width: number; height: number } | null {
  if (anchor.absX !== undefined && anchor.absY !== undefined) {
    return {
      x: layout.rowHeaderW + anchor.absX,
      y: 34 + layout.colHeaderH + anchor.absY,
      width: Math.max(minW, anchor.widthPx ?? 120),
      height: Math.max(minH, anchor.heightPx ?? 80),
    };
  }
  if (anchor.toRow < layout.rowStart || anchor.fromRow >= layout.rowEnd) return null;
  const fromC = Math.min(anchor.fromCol, Math.max(0, layout.colXs.length - 1));
  const fromR = Math.max(0, anchor.fromRow - layout.rowStart);
  const baseColX = layout.colXs[fromC] ?? 42;
  const offX = anchor.fromColOffPx ?? 0;
  const x = baseColX + offX;
  const y = (layout.rowYs[fromR] ?? 60) + (anchor.fromRowOffPx ?? 0);
  return resolveTwoCellSize(
    anchor,
    layout,
    baseColX,
    layout.colWidths[fromC] ?? 0,
    offX,
    x,
    y,
    minW,
    minH,
  );
}

export function resolveAnchorBounds(
  anchor: DrawingAnchor,
  layout: XlsxGridLayout,
  minW: number,
  minH: number,
): PictureBounds | null {
  const box = resolveWorksheetAnchorBounds(anchor, layout, minW, minH);
  const region = anchor.anchorRegion;
  return box && region
    ? {
        x: box.x + region.x * box.width,
        y: box.y + region.y * box.height,
        width: region.w * box.width,
        height: region.h * box.height,
      }
    : box;
}

export function computeXlsxOverflowWidth(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  r: number,
  c: number,
  baseW: number,
  defaultColW: number,
): number {
  let w = baseW;
  for (let nc = c + 1; nc < layout.colWidths.length; nc++) {
    const nKey = `${r}:${nc}`;
    if (layout.hiddenCells.has(nKey) || layout.mergeByOrigin.has(nKey)) break;
    if (sheet.cells.get(nKey)?.value) break;
    w += layout.colWidths[nc] ?? defaultColW;
  }
  return w;
}

/** Draws anchored XLSX charts (or explicit unavailable placeholders) onto the sheet canvas. (#522) */
export function drawSheetCharts(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  chartSheetFrame?: PictureBounds,
  locale?: VellumLocale,
  pictureBitmaps?: ReadonlyMap<string, CanvasImageSource | null>,
): void {
  const charts = sheet.charts ?? [];
  for (const item of chartSheetFrame ? charts.slice(0, 1) : charts) {
    const bounds = chartSheetFrame ?? resolveAnchorBounds(item, layout, 120, 80);
    if (!bounds) continue;
    if (item.chart) {
      const chart = pictureBitmaps ? withChartPictures(item.chart, pictureBitmaps) : item.chart;
      renderOoxmlChartToCanvas(ctx, chart, bounds, locale);
      continue;
    }
    ctx.save();
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([4, 3]);
    ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
    ctx.fillStyle = "#475569";
    ctx.font = "400 11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `[${item.fallbackLabel ?? "Chart unavailable"}]`,
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    ctx.restore();
  }
}

function lookupMediaBytes(
  media: Map<string, Uint8Array> | undefined,
  mediaPath: string,
): Uint8Array | undefined {
  if (!media) return undefined;
  const exact = media.get(mediaPath);
  if (exact) return exact;
  const target = mediaPath.toLowerCase();
  for (const [k, v] of media) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

export function appendDrawingLinks(
  links: PageLink[],
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  pageIndex: number,
) {
  const append = (
    kind: "image" | "shape",
    uri: string | undefined,
    anchor: Parameters<typeof resolveAnchorBounds>[0],
    rotation?: number,
  ) => {
    if (!uri) return;
    const bounds = resolveAnchorBounds(anchor, layout, 24, kind === "shape" ? 18 : 24);
    if (!bounds) return;
    const b = pictureLinkBounds(bounds, rotation);
    links.push({
      id: `xlsx-${kind}-${pageIndex}-${links.length}`,
      pageIndex,
      uri,
      destPageIndex: null,
      rect: {
        left: b.x / layout.width,
        top: b.y / layout.height,
        width: b.width / layout.width,
        height: b.height / layout.height,
      },
    });
  };
  for (const img of sheet.images ?? []) append("image", img.style?.href, img, img.style?.rot);
  for (const shape of sheet.shapes ?? []) append("shape", shape.href, shape, shape.rot);
}

interface SheetImage {
  inCell?: boolean;
  style?: PictureStyle;
  bounds: NonNullable<ReturnType<typeof resolveAnchorBounds>>;
  mediaPath: string;
  bitmap: ImageBitmap | null;
  reason?: string;
}

/** Decode before drawing so a suspended render never holds canvas state across documents. */
export async function prepareSheetImages(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  media: Map<string, Uint8Array> | undefined,
  cache: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
): Promise<SheetImage[]> {
  const placed: Array<Pick<SheetImage, "bounds" | "style" | "mediaPath" | "inCell">> =
    placeInCellImages(sheet, layout);
  for (const img of sheet.images ?? []) {
    const bounds = resolveAnchorBounds(img, layout, 24, 24);
    if (!bounds) continue;
    placed.push({ bounds, mediaPath: img.mediaPath, style: img.style });
  }
  if (placed.length === 0) return [];
  const batch = await decodeOfficeImagesBatch(
    placed.map((item) => item.mediaPath),
    (path) => lookupMediaBytes(media, path),
    cache,
  );
  if (OfficeBitmapCache.isDisposed(cache)) return [];
  for (const w of batch.warnings) onWarning?.(w);
  if (placed.some((item) => item.inCell && !batch.bitmaps.get(item.mediaPath))) {
    onWarning?.(documentWarnings.xlsxInCellImage);
  }
  return placed.map((item) => ({
    ...item,
    bitmap: batch.bitmaps.get(item.mediaPath) ?? null,
    reason: batch.reasons.get(item.mediaPath),
  }));
}

/** Draws embedded worksheet images onto the sheet canvas with exact oneCellAnchor sizing (#670, #709). */
export function drawSheetImages(
  ctx: CanvasRenderingContext2D,
  images: SheetImage[],
  inCell = false,
): void {
  for (const item of images) {
    const { bounds, bitmap, mediaPath, reason, style } = item;
    if (Boolean(item.inCell) !== inCell) continue;
    if (bitmap)
      paintPicture(ctx, bitmap, inCell ? containInCellImage(bounds, bitmap) : bounds, style);
    else if (!inCell)
      drawMissingImagePlaceholder(
        ctx,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        mediaPath,
        reason,
      );
  }
}

function overlapsShape(left: number, top: number, width: number, height: number, b: PictureBounds) {
  return left < b.x + b.width && left + width > b.x && top < b.y + b.height && top + height > b.y;
}

export function appendShapeSpans(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  spans: TextSpan[],
  startText: string,
  fontFamily?: string,
): string {
  let fullText = startText;
  if (!sheet.shapes?.length) return fullText;
  const measure = getPptxSpanMeasurer(fontFamily);
  for (const sh of sheet.shapes) {
    if (!sh.text) continue;
    const bounds = resolveAnchorBounds(sh, layout, 24, 18);
    if (!bounds) continue;
    fullText += " ";
    const start = fullText.length;
    fullText += sh.text;
    for (const run of positionShapeRuns(sh, bounds, measure)) {
      const { text, width, height, x, y, fontSize, bold, italic } = run;
      if (!text.trim() || width <= 0) continue;
      const left = x - width / 2;
      const top = y - height / 2;
      if (!overlapsShape(left, top, width, height, bounds)) continue;
      const charStart = start + run.offset;
      const box = transformPptxLineRect(left, top, width, height, {
        ...bounds,
        rot: sh.rot,
        paragraphs: [],
      });
      const rect = {
        left: box.x / layout.width,
        top: box.y / layout.height,
        width: box.w / layout.width,
        height: box.h / layout.height,
      };
      spans.push({ text, rect, fontSize, charStart, charEnd: charStart + text.length });
      registerSearchWidths(rect, () =>
        runOffsets(text, (ch) => measure(ch, fontSize, bold, italic)),
      );
    }
  }
  return fullText;
}

/** Draws embedded worksheet shapes and textboxes (`xdr:sp`) onto the sheet canvas (#1691). */
export function drawSheetShapes(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
  bulletBitmaps?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  for (const sh of sheet.shapes ?? []) {
    const bounds = resolveAnchorBounds(sh, layout, 24, 18);
    if (!bounds) continue;
    paintShape(
      ctx,
      sh,
      bounds,
      fontStack,
      sh.textColor ?? resolveContrastingTextColor(undefined, sh.fill),
      bulletBitmaps,
    );
  }
}
