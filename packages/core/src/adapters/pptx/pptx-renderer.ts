import type { RenderOptions } from "../../types.js";
import { applyCanvasRenderSize, resolveCanvasRenderSize } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { withChartPictures } from "../office-chart/extras/index.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImagesBatch, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { resolvePatternFillStyle } from "./pptx-color-utils.js";
import { drawConnectorPath } from "./pptx-connector.js";
import { traceCustomPath } from "./pptx-custom-geom.js";
import {
  applyLineDash,
  applyPptxPathFill,
  collectSlideMediaPaths,
  drawImageWithSrcRect,
  drawPresetShapePath,
  drawSlideBackground,
  paintPictureBackground,
  paintPptxSlideBackgroundFill,
  paintTiledPicture,
  resolveLinearGradientFill,
  tonePptxPictureBitmap,
  withPptxStrokeGeometry,
} from "./pptx-geometry.js";
import { correctedPicture } from "./pptx-picture-effects.js";
import { paintPptxEdgeEffects } from "./pptx-shape/edge-effects.js";
import { drawPptxTable } from "./pptx-table-render.js";
import { paintShadowedShape } from "./pptx-text/shadowed-shape.js";
import { drawPptxBoxTextLines, emitPptxTextWarnings } from "./pptx-text-render.js";
import type {
  PptxImage,
  PptxLayerElement,
  PptxParsedPresentation,
  PptxSlide,
  PptxTextBox,
} from "./pptx-types.js";
import { textFrame } from "./pptx-word-art.js";

function paintShapeFill(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  bitmapByPath: Map<string, ImageBitmap | null>,
): void {
  if (box.useSlideBackground) {
    ctx.save();
    if (typeof ctx.clip === "function") ctx.clip();
    paintPptxSlideBackgroundFill(ctx, box, bitmapByPath);
    ctx.restore();
    return;
  }
  const picture = box.fillImagePath ? bitmapByPath.get(box.fillImagePath) : undefined;
  if (picture) {
    const fillBmp = tonePptxPictureBitmap(picture, box.fillImageTone);
    ctx.save();
    if (typeof ctx.clip === "function") ctx.clip();
    if (!paintTiledPicture(ctx, fillBmp, box)) {
      ctx.drawImage(fillBmp, box.x, box.y, box.width, box.height);
    }
    ctx.restore();
  } else if (box.fillGradient) {
    ctx.fillStyle = resolveLinearGradientFill(
      ctx,
      box.fillGradient,
      box.x,
      box.y,
      box.width,
      box.height,
      box,
    );
    ctx.fill();
  } else if (box.fillPattern) {
    ctx.fillStyle = resolvePatternFillStyle(
      ctx,
      box.fillPattern,
      box.fillColor ?? box.fillPattern.fgColor,
    );
    ctx.fill();
  } else if (box.fillColor) {
    ctx.fillStyle = box.fillColor;
    ctx.fill();
  }
}

function paintShapeStroke(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  trace: (ctx: CanvasRenderingContext2D, b: PptxTextBox) => void = drawPresetShapePath,
): void {
  const { strokeColor } = box;
  if (!strokeColor) return;
  const sw = box.strokeWidth ?? 1;
  withPptxStrokeGeometry(ctx, box, (widthScale) => {
    ctx.strokeStyle = box.strokeGradient
      ? resolveLinearGradientFill(ctx, box.strokeGradient, box.x, box.y, box.width, box.height, box)
      : strokeColor;
    ctx.lineWidth = (box.doubleStroke ? sw / 3 : sw) * widthScale;
    applyLineDash(ctx, box.dashStyle, ctx.lineWidth / widthScale);
    if (!box.doubleStroke) {
      ctx.stroke();
      return;
    }
    for (const inset of [-sw / 3, sw / 3]) {
      const width = box.width - inset * 2,
        height = box.height - inset * 2;
      if (width <= 0 || height <= 0) continue;
      trace(ctx, { ...box, x: box.x + inset, y: box.y + inset, width, height });
      ctx.stroke();
    }
  });
}

function drawCustomShapeBackground(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  bitmapByPath: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
): void {
  const geom = box.customGeom;
  if (!geom || geom.invalid || geom.paths.length === 0) {
    // Do NOT draw a fallback rectangle covering surrounding content (#1669).
    onWarning?.(geom?.warning ?? "Invalid custom geometry path (a:custGeom); skipped fill.");
    return;
  }
  ctx.save();
  for (const path of geom.paths) {
    traceCustomPath(ctx, path, box.x, box.y, box.width, box.height);
    if (path.fill !== "none") {
      paintShapeFill(ctx, applyPptxPathFill(box, path.fill), bitmapByPath);
    }
    if (path.stroke !== false)
      paintShapeStroke(ctx, box, (c, b) => traceCustomPath(c, path, b.x, b.y, b.width, b.height));
  }
  ctx.restore();
}

function drawShapeBackground(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  bitmapByPath: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
): void {
  if (box.customGeom) {
    drawCustomShapeBackground(ctx, box, bitmapByPath, onWarning);
    return;
  }
  if (
    !box.useSlideBackground &&
    !box.fillColor &&
    !box.fillGradient &&
    !box.fillPattern &&
    !box.fillImagePath &&
    !box.strokeColor
  ) {
    return;
  }
  ctx.save();
  drawPresetShapePath(ctx, box);
  paintShapeFill(ctx, box, bitmapByPath);
  paintShapeStroke(ctx, box);
  ctx.restore();
}

function drawTextBox(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  fontStack: string,
  bitmapByPath: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
): void {
  // Apply flipH/flipV only to shape geometry, never mirroring text glyphs (#1573).
  withBoxTransform(ctx, box, () =>
    paintPptxEdgeEffects(ctx, box, (target) =>
      paintShadowedShape(target, box, () =>
        drawShapeBackground(target, box, bitmapByPath, onWarning),
      ),
    ),
  );
  if (box.paragraphs.length === 0) return;
  withBoxTransform(ctx, textFrame(box), () =>
    drawPptxBoxTextLines(ctx, box, fontStack, bitmapByPath),
  );
}

export { buildPptxSlideSpans } from "./pptx-slide-spans.js";

function withBoxTransform(
  ctx: CanvasRenderingContext2D,
  box: {
    x: number;
    y: number;
    width: number;
    height: number;
    rot?: number;
    flipH?: boolean;
    flipV?: boolean;
  },
  draw: () => void,
): void {
  if (!box.rot && !box.flipH && !box.flipV) {
    draw();
    return;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  ctx.save();
  ctx.translate(cx, cy);
  if (box.rot) ctx.rotate((box.rot * Math.PI) / 180);
  if (box.flipH || box.flipV) ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
  ctx.translate(-cx, -cy);
  draw();
  ctx.restore();
}

function drawPptxImage(
  ctx: CanvasRenderingContext2D,
  img: PptxImage,
  bmp: ImageBitmap | null | undefined,
  reason: string | undefined,
  bitmapByPath?: ReadonlyMap<string, ImageBitmap | null>,
): void {
  const hasClip = Boolean(img.shapeType && img.shapeType !== "rect");
  const shapeBox: PptxTextBox = { ...img, paragraphs: [] };
  const paint = (ctx: CanvasRenderingContext2D) => {
    paintPictureBackground(ctx, img, bitmapByPath);
    if (bmp) {
      ctx.save();
      const source = correctedPicture(bmp, img.corrections);
      if (img.opacity !== undefined) ctx.globalAlpha *= img.opacity;
      if (hasClip && typeof ctx.clip === "function") {
        ctx.save();
        drawPresetShapePath(ctx, shapeBox);
        ctx.clip();
        drawImageWithSrcRect(ctx, source, img.x, img.y, img.width, img.height, img.srcRect, img);
        ctx.restore();
      } else {
        drawImageWithSrcRect(ctx, source, img.x, img.y, img.width, img.height, img.srcRect, img);
      }
      ctx.restore();
    } else {
      drawMissingImagePlaceholder(ctx, img.x, img.y, img.width, img.height, img.mediaPath, reason);
    }
    if (img.strokeColor) {
      ctx.save();
      drawPresetShapePath(ctx, shapeBox);
      paintShapeStroke(ctx, shapeBox);
      ctx.restore();
    }
  };
  withBoxTransform(ctx, img, () => paintPptxEdgeEffects(ctx, img, paint));
}

function drawElement(
  ctx: CanvasRenderingContext2D,
  el: PptxLayerElement,
  bitmapByPath: Map<string, ImageBitmap | null>,
  fontStack: string,
  reasons?: Map<string, string>,
  onWarning?: (warning: string) => void,
  locale?: RenderOptions["locale"],
): void {
  if (el.kind === "textBox") {
    drawTextBox(ctx, el.item, fontStack, bitmapByPath, onWarning);
  } else if (el.kind === "connector") {
    withBoxTransform(ctx, el.item, () => drawConnectorPath(ctx, el.item));
  } else if (el.kind === "image") {
    drawPptxImage(
      ctx,
      el.item,
      bitmapByPath.get(el.item.mediaPath),
      reasons?.get(el.item.mediaPath),
      bitmapByPath,
    );
  } else if (el.kind === "table") {
    drawPptxTable(ctx, el.item, fontStack, bitmapByPath);
  } else if (el.kind === "chart") {
    const { x, y, width, height, chart } = el.item;
    const pictured = withChartPictures(chart, bitmapByPath);
    renderOoxmlChartToCanvas(ctx, pictured, { x, y, width, height }, locale);
  }
}

function drawLegacySlideOrder(
  ctx: CanvasRenderingContext2D,
  slide: PptxSlide,
  bitmapByPath: Map<string, ImageBitmap | null>,
  fontStack: string,
  reasons?: Map<string, string>,
  onWarning?: (warning: string) => void,
  locale?: RenderOptions["locale"],
): void {
  for (const img of slide.images)
    drawElement(ctx, { kind: "image", item: img }, bitmapByPath, fontStack, reasons, onWarning);
  for (const tbl of slide.tables) drawPptxTable(ctx, tbl, fontStack, bitmapByPath);
  for (const ch of slide.charts ?? []) {
    const { x, y, width, height, chart } = ch;
    const pictured = withChartPictures(chart, bitmapByPath);
    renderOoxmlChartToCanvas(ctx, pictured, { x, y, width, height }, locale);
  }
  for (const conn of slide.connectors ?? []) {
    withBoxTransform(ctx, conn, () => drawConnectorPath(ctx, conn));
  }
  for (const box of slide.textBoxes) drawTextBox(ctx, box, fontStack, bitmapByPath, onWarning);
}

export async function renderPptxSlideToCanvas(
  slide: PptxSlide,
  pres: PptxParsedPresentation,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  bitmapCache: Map<string, ImageBitmap | null>,
  fontFamily?: string,
  onWarning?: (warning: string) => void,
): Promise<void> {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const renderSize = applyCanvasRenderSize(
    canvas,
    resolveCanvasRenderSize(
      pres.slideWidthPt,
      pres.slideHeightPt,
      options.scale,
      dpr,
      rotation,
      "PPTX",
    ),
  );
  if (renderSize.warning) onWarning?.(renderSize.warning);

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const batch = await decodeOfficeImagesBatch(
    collectSlideMediaPaths(slide),
    (path) => pres.media.get(path),
    bitmapCache,
  );
  if (OfficeBitmapCache.isDisposed(bitmapCache)) return;
  for (const w of batch.warnings) onWarning?.(w);
  emitPptxTextWarnings(slide, onWarning);
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";

  ctx.save();
  ctx.fillStyle = slide.backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(renderSize.effectiveScale, renderSize.effectiveScale);
  ctx.translate(-pres.slideWidthPt / 2, -pres.slideHeightPt / 2);
  drawSlideBackground(ctx, slide, pres, batch.bitmaps);

  if (slide.elements?.length) {
    for (const el of slide.elements) {
      drawElement(ctx, el, batch.bitmaps, fontStack, batch.reasons, onWarning, options.locale);
    }
  } else {
    const { bitmaps, reasons } = batch;
    drawLegacySlideOrder(ctx, slide, bitmaps, fontStack, reasons, onWarning, options.locale);
  }
  ctx.restore();
}
