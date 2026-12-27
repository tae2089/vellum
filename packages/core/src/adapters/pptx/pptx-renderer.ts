import type { RenderOptions, TextSpan } from "../../types.js";
import { applyCanvasRenderSize, resolveCanvasRenderSize } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImagesBatch, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { registerSearchWidths, runOffsets } from "../office-search-widths.js";
import { resolvePatternFillStyle } from "./pptx-color-utils.js";
import { drawConnectorPath } from "./pptx-connector.js";
import { traceCustomPath } from "./pptx-custom-geom.js";
import {
  applyLineDash,
  collectSlideMediaPaths,
  drawImageWithSrcRect,
  drawPresetShapePath,
  drawSlideBackground,
  resolveLinearGradientFill,
} from "./pptx-geometry.js";
import { drawPptxTable, pushPptxTableSpans } from "./pptx-table-render.js";
import { measurePptxRunText } from "./pptx-text-layout.js";
import {
  drawPptxBoxTextLines,
  emitPptxTextWarnings,
  getPptxSpanMeasurer,
  transformPptxLineRect,
} from "./pptx-text-render.js";
import type {
  PptxImage,
  PptxLayerElement,
  PptxParsedPresentation,
  PptxSlide,
  PptxTextBox,
} from "./pptx-types.js";
import { layoutPptxTextBoxLines, type PptxLaidOutLine } from "./pptx-wrap.js";

function paintShapeFill(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  bitmapByPath: Map<string, ImageBitmap | null>,
): void {
  const fillBmp = box.fillImagePath ? bitmapByPath.get(box.fillImagePath) : undefined;
  if (fillBmp) {
    ctx.save();
    if (typeof ctx.clip === "function") ctx.clip();
    ctx.drawImage(fillBmp, box.x, box.y, box.width, box.height);
    ctx.restore();
  } else if (box.fillGradient) {
    ctx.fillStyle = resolveLinearGradientFill(
      ctx,
      box.fillGradient,
      box.x,
      box.y,
      box.width,
      box.height,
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

function paintShapeStroke(ctx: CanvasRenderingContext2D, box: PptxTextBox): void {
  if (!box.strokeColor) return;
  const sw = box.strokeWidth ?? 1;
  ctx.strokeStyle = box.strokeColor;
  ctx.lineWidth = sw;
  applyLineDash(ctx, box.dashStyle, sw);
  ctx.stroke();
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
    if (path.fill !== "none") paintShapeFill(ctx, box, bitmapByPath);
    if (path.stroke !== false) paintShapeStroke(ctx, box);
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
  withBoxTransform(ctx, box, () => drawShapeBackground(ctx, box, bitmapByPath, onWarning));
  if (box.paragraphs.length === 0) return;
  withBoxTransform(ctx, { ...box, flipH: false, flipV: false }, () =>
    drawPptxBoxTextLines(ctx, box, fontStack, bitmapByPath),
  );
}

function lineSearchOffsets(
  line: PptxLaidOutLine,
  span: TextSpan,
  measurer: ReturnType<typeof getPptxSpanMeasurer>,
) {
  const offsets = [0];
  let x = 0;
  for (const run of line.runs) {
    const size = run.baseline ? run.fontSize * 0.65 : run.fontSize;
    const xs = runOffsets(run.text, (ch) => measurePptxRunText(ch, size, run, measurer));
    if (xs.length !== run.text.length + 1) return [];
    for (let i = 1; i < xs.length; i++) offsets.push((x + xs[i] * run.width) / line.width);
    x += run.width;
  }
  const start = line.text.length - line.text.trimStart().length;
  return offsets.slice(start, start + span.text.length + 1);
}

export function buildPptxSlideSpans(
  slide: PptxSlide,
  slideW: number,
  slideH: number,
  fontFamily?: string,
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = "";
  const measurer = getPptxSpanMeasurer(fontFamily);

  const pushSpan = (
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    fontSize: number,
    noJoinSpace = false,
  ) => {
    const clean = text.trim();
    if (!clean) return;
    const sep = fullText && !noJoinSpace ? " " : "";
    const charStart = fullText.length + sep.length;
    fullText = `${fullText}${sep}${clean}`;
    const span: TextSpan = {
      text: clean,
      rect: { left: x / slideW, top: y / slideH, width: w / slideW, height: h / slideH },
      fontSize,
      charStart,
      charEnd: fullText.length,
    };
    spans.push(span);
    return span;
  };

  for (const box of slide.textBoxes) {
    for (const line of layoutPptxTextBoxLines(box, measurer)) {
      const r = transformPptxLineRect(line.x, line.y, Math.max(1, line.width), line.height, box);
      const span = pushSpan(
        line.text,
        r.x,
        r.y,
        r.w,
        r.h,
        line.runs[0]?.fontSize ?? 14,
        Boolean(line.softWrap && !line.droppedSpaceBefore),
      );
      if (span && !line.hasTabs && line.width > 0) {
        registerSearchWidths(span.rect, () => {
          return lineSearchOffsets(line, span, measurer);
        });
      }
    }
  }
  slide.tables.forEach((tbl, tableIndex) => {
    pushPptxTableSpans(tbl, (text, x, y, w, h, fontSize, row, column) => {
      const span = pushSpan(text, x, y, w, h, fontSize);
      if (span) span.tableCell = { tableIndex, row, column };
    });
  });
  for (const ch of slide.charts ?? []) {
    if (ch.chart.title) pushSpan(ch.chart.title, ch.x, ch.y, ch.width, 18, 12);
  }
  return { spans, fullText };
}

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
): void {
  const hasClip = Boolean(img.shapeType && img.shapeType !== "rect");
  const shapeBox: PptxTextBox = { ...img, paragraphs: [] };
  withBoxTransform(ctx, img, () => {
    if (bmp) {
      ctx.save();
      if (img.opacity !== undefined) ctx.globalAlpha *= img.opacity;
      if (hasClip && typeof ctx.clip === "function") {
        ctx.save();
        drawPresetShapePath(ctx, shapeBox);
        ctx.clip();
        drawImageWithSrcRect(ctx, bmp, img.x, img.y, img.width, img.height, img.srcRect);
        ctx.restore();
      } else {
        drawImageWithSrcRect(ctx, bmp, img.x, img.y, img.width, img.height, img.srcRect);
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
  });
}

function drawElement(
  ctx: CanvasRenderingContext2D,
  el: PptxLayerElement,
  bitmapByPath: Map<string, ImageBitmap | null>,
  fontStack: string,
  reasons?: Map<string, string>,
  onWarning?: (warning: string) => void,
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
    );
  } else if (el.kind === "table") {
    drawPptxTable(ctx, el.item, fontStack);
  } else if (el.kind === "chart") {
    renderOoxmlChartToCanvas(ctx, el.item.chart, {
      x: el.item.x,
      y: el.item.y,
      width: el.item.width,
      height: el.item.height,
    });
  }
}

function drawLegacySlideOrder(
  ctx: CanvasRenderingContext2D,
  slide: PptxSlide,
  bitmapByPath: Map<string, ImageBitmap | null>,
  fontStack: string,
  reasons?: Map<string, string>,
  onWarning?: (warning: string) => void,
): void {
  for (const img of slide.images)
    drawElement(ctx, { kind: "image", item: img }, bitmapByPath, fontStack, reasons, onWarning);
  for (const tbl of slide.tables) drawPptxTable(ctx, tbl, fontStack);
  for (const ch of slide.charts ?? []) {
    renderOoxmlChartToCanvas(ctx, ch.chart, {
      x: ch.x,
      y: ch.y,
      width: ch.width,
      height: ch.height,
    });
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
      drawElement(ctx, el, batch.bitmaps, fontStack, batch.reasons, onWarning);
    }
  } else {
    drawLegacySlideOrder(ctx, slide, batch.bitmaps, fontStack, batch.reasons, onWarning);
  }
  ctx.restore();
}
