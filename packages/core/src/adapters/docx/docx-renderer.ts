import type { RenderOptions } from "../../types.js";
import { applyCanvasRenderSize, resolveCanvasRenderSize } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImagesBatch, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { paintPicture } from "../office-picture.js";
import { resolveHeaderFooterEntryForPage } from "./docx-header-footer.js";
import { lineTextOffset } from "./docx-inline.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { drawLineNumbers } from "./docx-line-numbers.js";
import { getEffectiveFontSize } from "./docx-metrics.js";
import { resolvePageFields } from "./docx-page-fields.js";
import { drawParagraphBoxes, drawRunDecoration, drawRunTextAndMarks } from "./docx-run-draw.js";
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

function drawStyledLine(
  ctx: CanvasRenderingContext2D,
  line: LayoutLine,
  fontOptions?: DocxFontRenderOptions,
): void {
  // Share a single alphabetic baseline across mixed font sizes and smallCaps (#1581).
  const maxFont = Math.max(1, ...line.runs.map((r) => r.style.fontSize));
  const baselineY = line.y + lineTextOffset(line) + maxFont * 0.85;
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
  if (line.listMarker) {
    const firstFont = line.runs[0]?.style.fontSize ?? 11;
    ctx.font = `400 ${firstFont}px sans-serif`;
    ctx.fillStyle = "#111827";
    ctx.fillText(line.listMarker, line.x - (line.listMarkerOffset ?? 14), baselineY);
  }
  for (const run of line.runs) {
    if (run.style.inline) continue;
    const rx = line.x + run.x;
    const { style } = run;
    const effSize = getEffectiveFontSize(style);
    const ry =
      (style.vertAlign === "superscript"
        ? baselineY - style.fontSize * 0.35
        : style.vertAlign === "subscript"
          ? baselineY + style.fontSize * 0.2
          : baselineY) - (style.positionPt ?? 0);
    ctx.font = formatCanvasFont(style, fontOptions);
    drawRunTextAndMarks(ctx, run, rx, ry, effSize, Boolean(run.hyperlink));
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

function drawHeaderFooterLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  align: "left" | "center" | "right" | "justify" | "distribute",
  ps: DocxParsedDocument["pageSetup"],
  pageWidth: number,
  startY: number,
): void {
  const lines = text.split("\n").filter((l) => l.length > 0);
  if (lines.length === 0) return;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = align === "center" ? "center" : align === "right" ? "right" : "left";
  const x =
    align === "center"
      ? pageWidth / 2
      : align === "right"
        ? pageWidth - ps.marginRight
        : ps.marginLeft;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i] ?? "", x, startY + i * 12);
  }
  ctx.textAlign = prevAlign;
}

function drawPageBorders(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  ps: DocxParsedDocument["pageSetup"],
): void {
  const b = ps.pageBorders;
  if (!b) return;
  const pad = 12;
  const x1 = pad;
  const y1 = pad;
  const x2 = page.width - pad;
  const y2 = page.height - pad;
  const edges: Array<[typeof b.top, number, number, number, number]> = [
    [b.top, x1, y1, x2, y1],
    [b.bottom, x1, y2, x2, y2],
    [b.left, x1, y1, x1, y2],
    [b.right, x2, y1, x2, y2],
  ];
  ctx.save();
  for (const [edge, ax, ay, bx, by] of edges) {
    if (!edge) continue;
    ctx.strokeStyle = edge.color;
    ctx.lineWidth = edge.sizePt;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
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
): void {
  const ps = page.pageSetup ?? doc.pageSetup;
  const pageNo = page.displayPageNumber ?? page.pageIndex + 1;
  const secPageNo = page.sectionPageNumber ?? pageNo;
  const header = resolveHeaderFooterEntryForPage(
    ps.headers ?? doc.headers,
    doc.headerText,
    pageNo,
    totalPages,
    secPageNo,
    ps.pageNumberFormat,
  );
  const footer = resolveHeaderFooterEntryForPage(
    ps.footers ?? doc.footers,
    doc.footerText,
    pageNo,
    totalPages,
    secPageNo,
    ps.pageNumberFormat,
  );
  header.text = resolvePageFields(header.text, page);
  footer.text = resolvePageFields(footer.text, page);
  ctx.font = "400 9px sans-serif";
  ctx.fillStyle = "#6b7280";
  if (header.text) {
    drawHeaderFooterLines(
      ctx,
      header.text,
      header.align,
      ps,
      page.width,
      Math.max(16, ps.marginTop * 0.4),
    );
  }
  if (footer.text) {
    const fLines = footer.text.split("\n").filter((l) => l.length > 0).length;
    drawHeaderFooterLines(
      ctx,
      footer.text,
      footer.align,
      ps,
      page.width,
      page.height - Math.max(24, ps.marginBottom * 0.5) - Math.max(0, fLines - 1) * 12,
    );
  }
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

function drawVerticalCellLines(
  ctx: CanvasRenderingContext2D,
  cell: DocxLayoutPage["cells"][number],
  fontOptions?: DocxFontRenderOptions,
): void {
  const cellPad = 6;
  const dir = cell.textDirection;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cell.x, cell.y, cell.width, cell.height);
  ctx.clip();
  if (dir === "btLr") {
    ctx.translate(cell.x + cellPad, cell.y + cell.height - cellPad);
    ctx.rotate(-Math.PI / 2);
  } else if (dir === "tbRl") {
    ctx.translate(cell.x + cell.width - cellPad, cell.y + cellPad);
    ctx.rotate(Math.PI / 2);
  } else {
    ctx.translate(cell.x + cellPad + (cell.lines[0]?.height ?? 14), cell.y + cellPad);
    ctx.rotate(Math.PI / 2);
  }
  const baseLineY = cell.lines[0]?.y ?? cell.y + cellPad;
  for (const line of cell.lines) {
    drawStyledLine(ctx, { ...line, x: 0, y: line.y - baseLineY }, fontOptions);
  }
  ctx.restore();
}

function drawPageLayers(
  ctx: CanvasRenderingContext2D,
  page: DocxLayoutPage,
  fontOptions?: DocxFontRenderOptions,
): void {
  drawParagraphBoxes(ctx, page.paraBoxes);
  for (const cell of page.cells) {
    if (cell.shading) {
      ctx.fillStyle = cell.shading;
      ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
    }
    drawCellBordersCanvas(ctx, cell);
    if (isVerticalTextDirection(cell.textDirection)) {
      drawVerticalCellLines(ctx, cell, fontOptions);
    } else {
      for (const line of cell.lines) drawStyledLine(ctx, line, fontOptions);
    }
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
  drawHeaderFooter(ctx, page, doc, totalPages);
  const drawImages = (behind: boolean) => {
    for (const img of page.images) {
      if (Boolean(img.behindDoc) !== behind) continue;
      const bitmap = batch.bitmaps.get(img.mediaPath) ?? null;
      if (bitmap) {
        paintPicture(ctx, bitmap, img, img.pictureStyle);
      } else {
        drawMissingImagePlaceholder(
          ctx,
          img.x,
          img.y,
          img.width,
          img.height,
          img.mediaPath,
          batch.reasons.get(img.mediaPath),
        );
      }
    }
  };
  drawImages(true);
  drawPageLayers(ctx, page, fontOptions);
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

  drawImages(false);
  ctx.restore();
}
