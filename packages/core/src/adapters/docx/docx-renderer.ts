import type { RenderOptions } from "../../types.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import type { DocxParsedDocument } from "./docx-types.js";

function drawRunDecoration(
  ctx: CanvasRenderingContext2D,
  rx: number,
  y: number,
  width: number,
  style: LayoutLine["runs"][number]["style"],
  isLink: boolean,
): void {
  if (style.underline || isLink) {
    ctx.strokeStyle = isLink ? "#2563eb" : style.color;
    ctx.lineWidth = Math.max(0.75, style.fontSize / 16);
    ctx.beginPath();
    ctx.moveTo(rx, y + style.fontSize * 1.08);
    ctx.lineTo(rx + width, y + style.fontSize * 1.08);
    ctx.stroke();
  }
  if (style.strike) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = Math.max(0.75, style.fontSize / 16);
    ctx.beginPath();
    ctx.moveTo(rx, y + style.fontSize * 0.56);
    ctx.lineTo(rx + width, y + style.fontSize * 0.56);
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
  const mapped = fontOptions?.familyMap?.get(style.fontFamily) ?? style.fontFamily;
  const quoted =
    mapped.toLowerCase() === "sans-serif" || mapped.toLowerCase() === "serif"
      ? mapped
      : `"${mapped}"`;
  const stack = fontOptions?.disableBrowserFallback ? quoted : `${quoted}, sans-serif`;
  return `${fontStyle} ${fontWeight} ${style.fontSize}px ${stack}`;
}

function drawStyledLine(
  ctx: CanvasRenderingContext2D,
  line: LayoutLine,
  fontOptions?: DocxFontRenderOptions,
): void {
  if (line.listMarker) {
    const firstFont = line.runs[0]?.style.fontSize ?? 11;
    ctx.font = `400 ${firstFont}px sans-serif`;
    ctx.fillStyle = "#111827";
    ctx.fillText(line.listMarker, line.x - 14, line.y);
  }
  for (const run of line.runs) {
    const rx = line.x + run.x;
    const { style } = run;
    if (style.highlight) {
      ctx.fillStyle = style.highlight;
      ctx.fillRect(rx, line.y, run.width, style.fontSize * 1.2);
    }
    ctx.font = formatCanvasFont(style, fontOptions);
    ctx.fillStyle = run.hyperlink ? "#2563eb" : style.color;
    ctx.fillText(run.text, rx, line.y);
    drawRunDecoration(ctx, rx, line.y, run.width, style, Boolean(run.hyperlink));
  }
}

function expandFieldText(raw: string, pageNumber: number, totalPages: number): string {
  return raw.replaceAll("NUMPAGES", String(totalPages)).replaceAll("PAGE", String(pageNumber));
}

async function getCachedBitmap(
  mediaPath: string,
  doc: DocxParsedDocument,
  bitmapCache: Map<string, ImageBitmap>,
): Promise<ImageBitmap | null> {
  const existing = bitmapCache.get(mediaPath);
  if (existing) return existing;
  const raw = doc.media.get(mediaPath);
  if (!raw || typeof createImageBitmap === "undefined") return null;
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const lower = mediaPath.toLowerCase();
  const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png";
  const bitmap = await createImageBitmap(new Blob([copy], { type: mime }));
  bitmapCache.set(mediaPath, bitmap);
  return bitmap;
}

export async function renderDocxPageToCanvas(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  bitmapCache: Map<string, ImageBitmap>,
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

  if (doc.headerText) {
    ctx.font = "400 9px sans-serif";
    ctx.fillStyle = "#6b7280";
    ctx.fillText(
      expandFieldText(doc.headerText, page.pageIndex + 1, totalPages),
      doc.pageSetup.marginLeft,
      Math.max(16, doc.pageSetup.marginTop * 0.4),
    );
  }
  if (doc.footerText) {
    ctx.font = "400 9px sans-serif";
    ctx.fillStyle = "#6b7280";
    ctx.fillText(
      expandFieldText(doc.footerText, page.pageIndex + 1, totalPages),
      doc.pageSetup.marginLeft,
      page.height - Math.max(24, doc.pageSetup.marginBottom * 0.5),
    );
  }

  for (const cell of page.cells) {
    if (cell.shading) {
      ctx.fillStyle = cell.shading;
      ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
    }
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 0.75;
    ctx.strokeRect(cell.x, cell.y, cell.width, cell.height);
    for (const line of cell.lines) {
      drawStyledLine(ctx, line, fontOptions);
    }
  }

  for (const line of page.lines) {
    drawStyledLine(ctx, line, fontOptions);
  }

  for (const { img, bitmap } of bitmaps) {
    if (bitmap) {
      ctx.drawImage(bitmap, img.x, img.y, img.width, img.height);
    }
  }
  ctx.restore();
}
