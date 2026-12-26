import type { RenderOptions } from "../../types.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImageBitmap, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { resolveHeaderFooterForPage } from "./docx-header-footer.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { getEffectiveFontSize, getRunDisplayText } from "./docx-metrics.js";
import type { DocxParsedDocument } from "./docx-types.js";

function drawRunDecoration(
  ctx: CanvasRenderingContext2D,
  rx: number,
  baselineY: number,
  width: number,
  style: LayoutLine["runs"][number]["style"],
  isLink: boolean,
): void {
  const effSize = getEffectiveFontSize(style);
  if (style.underline || isLink) {
    ctx.strokeStyle = isLink ? "#2563eb" : style.color;
    ctx.lineWidth = Math.max(0.75, effSize / 16);
    ctx.beginPath();
    ctx.moveTo(rx, baselineY + Math.max(1.2, effSize * 0.14));
    ctx.lineTo(rx + width, baselineY + Math.max(1.2, effSize * 0.14));
    ctx.stroke();
  }
  if (style.strike) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = Math.max(0.75, effSize / 16);
    ctx.beginPath();
    ctx.moveTo(rx, baselineY - effSize * 0.28);
    ctx.lineTo(rx + width, baselineY - effSize * 0.28);
    ctx.stroke();
  }
}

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

function drawStyledLine(
  ctx: CanvasRenderingContext2D,
  line: LayoutLine,
  fontOptions?: DocxFontRenderOptions,
): void {
  // Share a single alphabetic baseline across mixed font sizes and smallCaps (#1581).
  const maxFont = Math.max(1, ...line.runs.map((r) => r.style.fontSize));
  const baselineY = line.y + maxFont * 0.85;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  if (line.listMarker) {
    const firstFont = line.runs[0]?.style.fontSize ?? 11;
    ctx.font = `400 ${firstFont}px sans-serif`;
    ctx.fillStyle = "#111827";
    ctx.fillText(line.listMarker, line.x - (line.listMarkerOffset ?? 14), baselineY);
  }
  for (const run of line.runs) {
    const rx = line.x + run.x;
    const { style } = run;
    const effSize = getEffectiveFontSize(style);
    const ry =
      style.vertAlign === "superscript"
        ? baselineY - style.fontSize * 0.35
        : style.vertAlign === "subscript"
          ? baselineY + style.fontSize * 0.2
          : baselineY;
    if (style.highlight) {
      ctx.fillStyle = style.highlight;
      ctx.fillRect(rx, ry - effSize * 0.88, run.width, effSize * 1.18);
    }
    ctx.font = formatCanvasFont(style, fontOptions);
    ctx.fillStyle = run.hyperlink ? "#2563eb" : style.color;
    ctx.fillText(getRunDisplayText(run.text, style), rx, ry);
    drawRunDecoration(ctx, rx, ry, run.width, style, Boolean(run.hyperlink));
  }
  ctx.restore();
}

function drawHeaderFooter(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
): void {
  const ps = page.pageSetup ?? doc.pageSetup;
  const pageNo = page.pageIndex + 1;
  const secPageNo = page.sectionPageNumber ?? pageNo;
  const header = resolveHeaderFooterForPage(
    ps.headers ?? doc.headers,
    doc.headerText,
    pageNo,
    totalPages,
    secPageNo,
  );
  const footer = resolveHeaderFooterForPage(
    ps.footers ?? doc.footers,
    doc.footerText,
    pageNo,
    totalPages,
    secPageNo,
  );
  ctx.font = "400 9px sans-serif";
  ctx.fillStyle = "#6b7280";
  if (header) {
    ctx.fillText(header, ps.marginLeft, Math.max(16, ps.marginTop * 0.4));
  }
  if (footer) {
    ctx.fillText(footer, ps.marginLeft, page.height - Math.max(24, ps.marginBottom * 0.5));
  }
}
async function getCachedBitmap(
  mediaPath: string,
  doc: DocxParsedDocument,
  bitmapCache: Map<string, ImageBitmap | null>,
): Promise<ImageBitmap | null> {
  const { bitmap } = await decodeOfficeImageBitmap(
    mediaPath,
    doc.media.get(mediaPath),
    bitmapCache,
  );
  return bitmap;
}

function drawShape(ctx: CanvasRenderingContext2D, shape: DocxLayoutPage["shapes"][number]): void {
  ctx.save();
  ctx.beginPath();
  if (shape.shapeType === "ellipse") {
    ctx.ellipse(
      shape.x + shape.width / 2,
      shape.y + shape.height / 2,
      shape.width / 2,
      shape.height / 2,
      0,
      0,
      Math.PI * 2,
    );
  } else if (shape.shapeType === "roundRect" && typeof ctx.roundRect === "function") {
    ctx.roundRect(shape.x, shape.y, shape.width, shape.height, 6);
  } else {
    ctx.rect(shape.x, shape.y, shape.width, shape.height);
  }
  if (shape.fill) {
    ctx.fillStyle = shape.fill;
    ctx.fill();
  }
  if (shape.stroke) {
    ctx.strokeStyle = shape.stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  if (shape.text) {
    ctx.fillStyle = "#0f172a";
    ctx.font = "400 10px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(shape.text, shape.x + 8, shape.y + shape.height / 2, shape.width - 16);
  }
  ctx.restore();
}

function drawPageLayers(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  fontOptions?: DocxFontRenderOptions,
): void {
  for (const cell of page.cells) {
    if (cell.shading) {
      ctx.fillStyle = cell.shading;
      ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
    }
    ctx.strokeStyle = cell.borderColor ?? "#cbd5e1";
    ctx.lineWidth = cell.borderSizePt ?? 0.75;
    ctx.strokeRect(cell.x, cell.y, cell.width, cell.height);
    for (const line of cell.lines) drawStyledLine(ctx, line, fontOptions);
  }
  for (const line of page.lines) drawStyledLine(ctx, line, fontOptions);
  for (const shape of page.shapes) drawShape(ctx, shape);
  for (const ch of page.charts ?? []) {
    renderOoxmlChartToCanvas(ctx, ch.chart, {
      x: ch.x,
      y: ch.y,
      width: ch.width,
      height: ch.height,
    });
  }
}

export async function renderDocxPageToCanvas(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  bitmapCache: Map<string, ImageBitmap | null>,
  fontOptions?: DocxFontRenderOptions,
): Promise<void> {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const swapped = rotation === 90 || rotation === 270;
  const cssWidth = Math.max(1, Math.round((swapped ? page.height : page.width) * options.scale));
  const cssHeight = Math.max(1, Math.round((swapped ? page.width : page.height) * options.scale));

  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.max(1, Math.round(cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(cssHeight * dpr));

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const bitmaps = await Promise.all(
    page.images.map(async (img) => ({
      img,
      bitmap: await getCachedBitmap(img.mediaPath, doc, bitmapCache),
    })),
  );

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(options.scale * dpr, options.scale * dpr);
  ctx.translate(-page.width / 2, -page.height / 2);
  ctx.textBaseline = "top";

  drawHeaderFooter(ctx, page, doc, totalPages);
  drawPageLayers(ctx, page, fontOptions);

  if (page.footnoteDividerY !== undefined) {
    const ps = page.pageSetup ?? doc.pageSetup;
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(ps.marginLeft, page.footnoteDividerY);
    ctx.lineTo(ps.marginLeft + 140, page.footnoteDividerY);
    ctx.stroke();
  }

  for (const { img, bitmap } of bitmaps) {
    if (bitmap) {
      ctx.drawImage(bitmap, img.x, img.y, img.width, img.height);
    } else {
      drawMissingImagePlaceholder(ctx, img.x, img.y, img.width, img.height, img.mediaPath);
    }
  }
  ctx.restore();
}
