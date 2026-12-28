import type { RenderOptions } from "../../types.js";
import { applyCanvasRenderSize, resolveCanvasRenderSize } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImagesBatch, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { paintPicture } from "../office-picture.js";
import { drawShape } from "./docx-drawing-shape.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { drawLineNumbers } from "./docx-line-numbers.js";
import { estimateTextWidth, getEffectiveFontSize } from "./docx-metrics.js";
import { drawCellLines, drawClipped } from "./docx-page/cell-clip.js";
import type { OverstrikeStyle } from "./docx-page/display-field.js";
import { headerFooterLines } from "./docx-page/header-footer-lines.js";
import { drawListMarker, lineBaseline, runBaseline } from "./docx-page/list-marker.js";
import { drawBorderLine, pageBorderPlan } from "./docx-page/page-borders.js";
import { drawUpright } from "./docx-page/upright-text.js";
import { verticalFrame } from "./docx-page/vertical-cell.js";
import { applyKerning } from "./docx-para/kerning.js";
import { drawPictureBulletFallback } from "./docx-para/picture-bullet-fallback.js";
import { paintDocxShading } from "./docx-para/shading-pattern.js";
import { drawParagraphBoxes, drawRunDecoration, drawRunTextAndMarks } from "./docx-run-draw.js";
import { type BorderSide, strokeBevelEdge } from "./docx-table/border-3d.js";
import { lightInkOverDarkPictures } from "./docx-table/ink-on-picture.js";
import { drawCellBordersCanvas, isVerticalTextDirection } from "./docx-table-borders.js";
import type { DocxParsedDocument } from "./docx-types.js";

export interface DocxFontRenderOptions {
  familyMap?: Map<string, string>;
  disableBrowserFallback?: boolean;
}

function formatCanvasFont(
  style: LayoutLine["runs"][number]["style"],
  fontOptions?: DocxFontRenderOptions,
): string {
  const fontWeight = style.bold ? "700" : "400";
  const fontStyle = style.italic ? "italic" : "normal";
  const effSize = getEffectiveFontSize(style);
  const mapped = fontOptions?.familyMap?.get(style.fontFamily) ?? style.fontFamily;
  const quoted =
    mapped.toLowerCase() === "sans-serif" || mapped.toLowerCase() === "serif"
      ? mapped
      : `"${mapped}"`;
  const stack = fontOptions?.disableBrowserFallback ? quoted : `${quoted}, sans-serif`;
  return `${fontStyle} ${fontWeight} ${effSize}px ${stack}`;
}

function paintRunText(
  ctx: CanvasRenderingContext2D,
  run: LayoutLine["runs"][number],
  x: number,
  y: number,
  size: number,
  upright: boolean,
): void {
  const link = Boolean(run.hyperlink);
  const { overstrike } = run.style as OverstrikeStyle;
  if (overstrike) {
    ctx.fillStyle = link ? "#2563eb" : run.style.color;
    for (const part of overstrike)
      ctx.fillText(part, x + (run.width - estimateTextWidth(part, run.style)) / 2, y);
    return;
  }
  if (!upright) {
    drawRunTextAndMarks(ctx, run, x, y, size, link);
    return;
  }
  drawUpright(ctx, run.text, x, y, size, (text, at) => {
    const width = estimateTextWidth(text, run.style);
    drawRunTextAndMarks(ctx, { ...run, text, width }, at, y, size, link);
    return width;
  });
}

function drawStyledLine(
  ctx: CanvasRenderingContext2D,
  line: LayoutLine,
  fontOptions?: DocxFontRenderOptions,
  upright = false,
): void {
  // Share a single alphabetic baseline across mixed font sizes and smallCaps (#1581).
  const baselineY = lineBaseline(line);
  ctx.save();
  ctx.textBaseline = "alphabetic";
  for (const offset of line.barOffsets ?? []) {
    ctx.fillStyle = "#111827";
    ctx.fillRect(line.x + offset, line.y, 0.8, line.height);
  }
  if (line.bidi) {
    ctx.direction = "rtl";
    ctx.textAlign = "left";
  }
  drawListMarker(ctx, line, baselineY);
  for (const run of line.runs) {
    if (run.style.inline) continue;
    const rx = line.x + run.x;
    const { style } = run;
    const effSize = getEffectiveFontSize(style);
    const ry = runBaseline(run, baselineY);
    ctx.font = formatCanvasFont(style, fontOptions);
    applyKerning(ctx, style);
    paintRunText(ctx, run, rx, ry, effSize, upright);
    if (style.ruby && run.width > 0) {
      const rt = style.ruby;
      ctx.save();
      ctx.textAlign = "center";
      ctx.font = formatCanvasFont(
        { ...style, fontSize: rt.fontSize, fontFamily: rt.fontFamily },
        fontOptions,
      );
      ctx.fillStyle = rt.color;
      ctx.fillText(rt.text, rx + run.width / 2, ry - rt.raise, run.width);
      ctx.restore();
    }
    drawRunDecoration(ctx, rx, ry, run.width, style, Boolean(run.hyperlink), run.text);
  }
  ctx.restore();
}

function drawPageBorders(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  ps: DocxParsedDocument["pageSetup"],
): void {
  const number = page.sectionPageNumber ?? page.pageIndex + 1;
  const plan = pageBorderPlan(ps, page.width, page.height, number);
  if (!plan) return;
  ctx.save();
  for (const [name, line] of Object.entries(plan)) {
    const side = name as BorderSide;
    const edge = ps.pageBorders?.[side];
    const ends = [...line.from, ...line.to] as [number, number, number, number];
    if (!edge || !strokeBevelEdge(ctx, edge, ends, side)) drawBorderLine(ctx, line);
  }
  ctx.restore();
}

function drawPageWatermark(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
): void {
  const wm = (page.pageSetup?.headers ?? doc.headers)?.watermark;
  if (!wm?.text) return;
  const estSize = Math.round((page.width * 0.9) / Math.max(4, wm.text.length * 0.65));
  const fontSize = Math.max(32, Math.min(96, estSize));
  ctx.save();
  ctx.translate(page.width / 2, page.height / 2);
  ctx.rotate((wm.angleDeg * Math.PI) / 180);
  ctx.globalAlpha = Math.max(0, Math.min(1, wm.opacity));
  ctx.fillStyle = wm.color;
  ctx.font = `700 ${fontSize}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(wm.text, 0, 0);
  ctx.restore();
}

function drawHeaderFooter(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  fontOptions?: DocxFontRenderOptions,
): void {
  ctx.save();
  ctx.textAlign = "left";
  for (const line of page.headerFooter ?? headerFooterLines(page, doc, totalPages)) {
    for (const run of line.runs) {
      const color = run.hyperlink ? "#2563eb" : run.style.color;
      ctx.font = formatCanvasFont(run.style, fontOptions);
      ctx.fillStyle = color;
      ctx.fillText(run.text, line.x + run.x, line.y);
      const under = run.hyperlink || run.style.underline;
      if (under) ctx.fillRect(line.x + run.x, line.y + run.style.fontSize + 0.5, run.width, 0.6);
    }
  }
  ctx.restore();
}
function drawVerticalCellLines(
  ctx: CanvasRenderingContext2D,
  cell: DocxLayoutPage["cells"][number],
  fontOptions?: DocxFontRenderOptions,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(cell.x, cell.y, cell.width, cell.height);
  ctx.clip();
  const { x, y, turn } = verticalFrame(cell);
  ctx.translate(x, y);
  ctx.rotate((turn * Math.PI) / 2);
  const baseLineY = cell.lines[0]?.y ?? cell.y + 6;
  for (const line of cell.lines) {
    drawStyledLine(
      ctx,
      { ...line, x: 0, y: line.y - baseLineY },
      fontOptions,
      turn === 1 && !cell.sideways,
    );
  }
  ctx.restore();
}

function drawCell(
  ctx: CanvasRenderingContext2D,
  cell: DocxLayoutPage["cells"][number],
  fontOptions?: DocxFontRenderOptions,
) {
  paintDocxShading(ctx, cell, cell.shading, cell.shadingPattern);
  drawCellBordersCanvas(ctx, cell);
  if (isVerticalTextDirection(cell.textDirection)) {
    drawVerticalCellLines(ctx, cell, fontOptions);
  } else {
    drawCellLines(ctx, cell, () => {
      for (const line of cell.lines) drawStyledLine(ctx, line, fontOptions);
    });
  }
}

function drawShapes(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  behind: boolean,
  paint: PaintPicture,
  fontOptions?: DocxFontRenderOptions,
) {
  for (const shape of page.shapes) {
    if (Boolean(shape.behind) === behind)
      drawClipped(ctx, shape.clip, () => {
        if (shape.picture) paint(shape.picture);
        else paintShape(ctx, shape, fontOptions);
      });
  }
}

function paintShape(
  ctx: CanvasRenderingContext2D,
  shape: DocxLayoutPage["shapes"][number],
  fontOptions?: DocxFontRenderOptions,
) {
  drawShape(ctx, shape);
  if (!shape.lines) return;
  ctx.save();
  if (shape.rot) {
    const cx = shape.x + shape.width / 2;
    const cy = shape.y + shape.height / 2;
    ctx.translate(cx, cy);
    ctx.rotate((shape.rot * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  ctx.beginPath();
  ctx.rect(shape.x, shape.y, shape.width, shape.height);
  ctx.clip();
  for (const cell of shape.cells ?? []) drawCell(ctx, cell, fontOptions);
  for (const line of shape.lines) drawStyledLine(ctx, line, fontOptions);
  ctx.restore();
}

/** A fill that belongs to the header or footer, as layout marks it. */
const isHeaderBox = (box: object) => "inHeader" in box;

function drawPageLayers(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  paint: PaintPicture,
  fontOptions?: DocxFontRenderOptions,
  locale?: RenderOptions["locale"],
): void {
  drawParagraphBoxes(
    ctx,
    page.paraBoxes?.filter((box) => !isHeaderBox(box)),
  );
  drawShapes(ctx, page, true, paint, fontOptions);
  for (const rule of page.columnRules ?? []) {
    ctx.fillStyle = "#111827";
    ctx.fillRect(rule.x - 0.375, rule.top, 0.75, rule.bottom - rule.top);
  }
  for (const cell of page.cells) drawCell(ctx, cell, fontOptions);
  for (const line of page.lines) drawStyledLine(ctx, line, fontOptions);
  drawShapes(ctx, page, false, paint, fontOptions);
  for (const ch of page.charts ?? []) {
    const { x, y, width, height } = ch;
    drawClipped(ctx, ch.clip, () =>
      renderOoxmlChartToCanvas(ctx, ch.chart, { x, y, width, height }, locale),
    );
  }
}

type ImageLayer = "under" | "behind" | "front";

function drawImageLayer(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  batch: ImageBatch,
  layer: ImageLayer,
) {
  for (const img of page.images) {
    if (img.grouped) continue;
    if ((img.underText ? "under" : img.behindDoc ? "behind" : "front") === layer)
      paintImage(ctx, batch, img);
  }
}

type ImageBatch = Awaited<ReturnType<typeof decodeOfficeImagesBatch>>;
type PaintPicture = (img: DocxLayoutPage["images"][number]) => void;

function paintImage(
  ctx: CanvasRenderingContext2D,
  batch: ImageBatch,
  img: DocxLayoutPage["images"][number],
) {
  const bitmap = batch.bitmaps.get(img.mediaPath) ?? null;
  drawClipped(ctx, img.clip, () => {
    if (bitmap) {
      paintPicture(ctx, bitmap, img, img.pictureStyle);
    } else if (img.pictureBulletFallback) {
      drawPictureBulletFallback(ctx, img);
    } else {
      const reason = batch.reasons.get(img.mediaPath);
      const { x, y, width, height, mediaPath } = img;
      drawMissingImagePlaceholder(ctx, x, y, width, height, mediaPath, reason);
    }
  });
}

export async function renderDocxPageToCanvas(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  bitmapCache: Map<string, ImageBitmap | null>,
  fontOptions?: DocxFontRenderOptions,
  onWarning?: (warning: string) => void,
): Promise<void> {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const renderSize = applyCanvasRenderSize(
    canvas,
    resolveCanvasRenderSize(page.width, page.height, options.scale, dpr, rotation, "DOCX"),
  );
  if (renderSize.warning) onWarning?.(renderSize.warning);

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const batch = await decodeOfficeImagesBatch(
    page.images.map((img) => img.mediaPath),
    (path) => doc.media.get(path),
    bitmapCache,
  );
  if (OfficeBitmapCache.isDisposed(bitmapCache)) return;
  for (const w of batch.warnings) onWarning?.(w);

  ctx.save();
  ctx.fillStyle = doc.pageBackground ?? "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(renderSize.effectiveScale, renderSize.effectiveScale);
  ctx.translate(-page.width / 2, -page.height / 2);
  ctx.textBaseline = "top";

  drawPageBorders(ctx, page, page.pageSetup ?? doc.pageSetup);
  drawPageWatermark(ctx, page, doc);
  lightInkOverDarkPictures(page, batch.bitmaps, doc.pageBackground);
  const drawImages = (layer: ImageLayer) => drawImageLayer(ctx, page, batch, layer);
  drawImages("under");
  // The header's own fills go under its text, not with the body's over it (#3430).
  drawParagraphBoxes(ctx, page.paraBoxes?.filter(isHeaderBox));
  drawHeaderFooter(ctx, page, doc, totalPages, fontOptions);
  drawImages("behind");
  const paint: PaintPicture = (img) => paintImage(ctx, batch, img);
  drawPageLayers(ctx, page, paint, fontOptions, options.locale);
  drawLineNumbers(ctx, page, doc.pageSetup);

  if (page.footnoteDividerY !== undefined) {
    const ps = page.pageSetup ?? doc.pageSetup;
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(ps.marginLeft, page.footnoteDividerY);
    ctx.lineTo(ps.marginLeft + 140, page.footnoteDividerY);
    ctx.stroke();
  }

  drawImages("front");
  ctx.restore();
}
