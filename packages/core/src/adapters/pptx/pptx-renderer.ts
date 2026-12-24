import type { RenderOptions, TextSpan } from "../../types.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import type { PptxParsedPresentation, PptxSlide, PptxTable, PptxTextBox } from "./pptx-types.js";

function drawTextBox(ctx: CanvasRenderingContext2D, box: PptxTextBox, fontStack: string): void {
  let cursorY = box.y;
  ctx.textBaseline = "top";
  for (const para of box.paragraphs) {
    ctx.font = `${para.bold ? "700" : "400"} ${para.fontSize}px ${fontStack}`;
    ctx.fillStyle = para.color;
    ctx.textAlign = para.align;
    let tx = box.x;
    if (para.align === "center") tx = box.x + box.width / 2;
    else if (para.align === "right") tx = box.x + box.width;
    ctx.fillText(para.text, tx, cursorY, box.width);
    cursorY += para.fontSize * 1.4;
  }
  ctx.textAlign = "left";
}

function drawTable(ctx: CanvasRenderingContext2D, table: PptxTable, fontStack: string): void {
  const rowCount = Math.max(1, table.rows.length);
  const colCount = Math.max(1, Math.max(...table.rows.map((r) => r.length)));
  const cellW = table.width / colCount;
  const cellH = table.height / rowCount;
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 0.75;

  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r] ?? [];
    for (let c = 0; c < colCount; c++) {
      const x = table.x + c * cellW;
      const y = table.y + r * cellH;
      ctx.fillStyle = r === 0 ? "#dbeafe" : "#ffffff";
      ctx.fillRect(x, y, cellW, cellH);
      ctx.strokeRect(x, y, cellW, cellH);
      ctx.fillStyle = "#0f172a";
      ctx.font = `${r === 0 ? "700" : "400"} 11px ${fontStack}`;
      ctx.fillText(row[c] ?? "", x + 6, y + cellH / 2, cellW - 12);
    }
  }
}

export function buildPptxSlideSpans(
  slide: PptxSlide,
  slideW: number,
  slideH: number,
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = "";

  const pushSpan = (text: string, x: number, y: number, w: number, h: number, fontSize: number) => {
    const clean = text.trim();
    if (!clean) return;
    const charStart = fullText ? fullText.length + 1 : 0;
    fullText = fullText ? `${fullText} ${clean}` : clean;
    spans.push({
      text: clean,
      rect: { left: x / slideW, top: y / slideH, width: w / slideW, height: h / slideH },
      fontSize,
      charStart,
      charEnd: fullText.length,
    });
  };

  for (const box of slide.textBoxes) {
    let cursorY = box.y;
    for (const para of box.paragraphs) {
      pushSpan(para.text, box.x, cursorY, box.width, para.fontSize * 1.3, para.fontSize);
      cursorY += para.fontSize * 1.4;
    }
  }
  for (const tbl of slide.tables) {
    const rowH = tbl.height / Math.max(1, tbl.rows.length);
    for (let r = 0; r < tbl.rows.length; r++) {
      const row = tbl.rows[r] ?? [];
      const colW = tbl.width / Math.max(1, row.length);
      for (let c = 0; c < row.length; c++) {
        pushSpan(row[c] ?? "", tbl.x + c * colW, tbl.y + r * rowH, colW, rowH, 11);
      }
    }
  }
  for (const ch of slide.charts ?? []) {
    if (ch.chart.title) pushSpan(ch.chart.title, ch.x, ch.y, ch.width, 18, 12);
  }
  return { spans, fullText };
}

async function getBitmap(
  mediaPath: string,
  pres: PptxParsedPresentation,
  cache: Map<string, ImageBitmap>,
): Promise<ImageBitmap | null> {
  const cached = cache.get(mediaPath);
  if (cached) return cached;
  const raw = pres.media.get(mediaPath);
  if (!raw || typeof createImageBitmap === "undefined") return null;
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const lower = mediaPath.toLowerCase();
  const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png";
  const bitmap = await createImageBitmap(new Blob([copy], { type: mime }));
  cache.set(mediaPath, bitmap);
  return bitmap;
}

export async function renderPptxSlideToCanvas(
  slide: PptxSlide,
  pres: PptxParsedPresentation,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  bitmapCache: Map<string, ImageBitmap>,
  fontFamily?: string,
): Promise<void> {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const swapped = rotation === 90 || rotation === 270;
  const cssW = Math.max(
    1,
    Math.round((swapped ? pres.slideHeightPt : pres.slideWidthPt) * options.scale),
  );
  const cssH = Math.max(
    1,
    Math.round((swapped ? pres.slideWidthPt : pres.slideHeightPt) * options.scale),
  );
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const images = await Promise.all(
    slide.images.map(async (img) => ({
      img,
      bitmap: await getBitmap(img.mediaPath, pres, bitmapCache),
    })),
  );
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";

  ctx.save();
  ctx.fillStyle = slide.backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(options.scale * dpr, options.scale * dpr);
  ctx.translate(-pres.slideWidthPt / 2, -pres.slideHeightPt / 2);

  for (const { img, bitmap } of images) {
    if (bitmap) ctx.drawImage(bitmap, img.x, img.y, img.width, img.height);
  }
  for (const tbl of slide.tables) drawTable(ctx, tbl, fontStack);
  for (const ch of slide.charts ?? []) {
    renderOoxmlChartToCanvas(ctx, ch.chart, {
      x: ch.x,
      y: ch.y,
      width: ch.width,
      height: ch.height,
    });
  }
  for (const box of slide.textBoxes) drawTextBox(ctx, box, fontStack);
  ctx.restore();
}
