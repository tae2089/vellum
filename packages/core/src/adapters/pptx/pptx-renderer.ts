import type { RenderOptions, TextSpan } from "../../types.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImageBitmap, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import type { PptxParsedPresentation, PptxSlide, PptxTable, PptxTextBox } from "./pptx-types.js";
import { layoutPptxTextBoxLines, resolvePptxTableGeometry, wrapPptxCellText } from "./pptx-wrap.js";

function drawShapePath(ctx: CanvasRenderingContext2D, box: PptxTextBox): void {
  const { x, y, width, height, shapeType } = box;
  ctx.beginPath();
  if (shapeType === "ellipse") {
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
  } else if (shapeType === "roundRect" && typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, width, height, Math.min(8, width / 6, height / 6));
  } else if (shapeType === "triangle") {
    ctx.moveTo(x + width / 2, y);
    ctx.lineTo(x + width, y + height);
    ctx.lineTo(x, y + height);
    ctx.closePath();
  } else {
    ctx.rect(x, y, width, height);
  }
}

function drawShapeBackground(ctx: CanvasRenderingContext2D, box: PptxTextBox): void {
  if (!box.fillColor && !box.strokeColor) return;
  ctx.save();
  drawShapePath(ctx, box);
  if (box.fillColor) {
    ctx.fillStyle = box.fillColor;
    ctx.fill();
  }
  if (box.strokeColor) {
    ctx.strokeStyle = box.strokeColor;
    ctx.lineWidth = box.strokeWidth ?? 1;
    ctx.stroke();
  }
  ctx.restore();
}

function drawTextBox(ctx: CanvasRenderingContext2D, box: PptxTextBox, fontStack: string): void {
  drawShapeBackground(ctx, box);
  if (box.paragraphs.length === 0) return;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (const line of layoutPptxTextBoxLines(box)) {
    if (line.listMarker && line.markerX !== undefined) {
      const mSize = line.runs[0]?.fontSize ?? 14;
      ctx.font = `400 ${mSize}px ${fontStack}`;
      ctx.fillStyle = line.runs[0]?.color ?? "#0f172a";
      ctx.fillText(line.listMarker, line.markerX, line.y);
    }
    let runX = line.x;
    for (const run of line.runs) {
      const stylePrefix = run.italic ? "italic " : "";
      ctx.font = `${stylePrefix}${run.bold ? "700" : "400"} ${run.fontSize}px ${fontStack}`;
      ctx.fillStyle = run.color;
      ctx.fillText(run.text, runX, line.y);
      runX += typeof ctx.measureText === "function" ? ctx.measureText(run.text).width : run.width;
    }
  }
}

function drawTableCell(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  isHeader: boolean,
  fontStack: string,
): void {
  ctx.fillStyle = isHeader ? "#dbeafe" : "#ffffff";
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = "#0f172a";
  ctx.font = `${isHeader ? "700" : "400"} 11px ${fontStack}`;
  const wrapped = wrapPptxCellText(text, Math.max(12, w - 10), 11, isHeader);
  let cy = y + 5;
  for (const line of wrapped) {
    if (cy + 11 > y + h + 2) break;
    ctx.fillText(line, x + 5, cy);
    cy += 14;
  }
}

function drawTable(ctx: CanvasRenderingContext2D, table: PptxTable, fontStack: string): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(table);
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 0.75;
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r] ?? [];
    for (let c = 0; c < colWs.length; c++) {
      drawTableCell(
        ctx,
        row[c] ?? "",
        colXs[c] ?? table.x,
        rowYs[r] ?? table.y,
        colWs[c] ?? 60,
        rowHs[r] ?? 24,
        r === 0,
        fontStack,
      );
    }
  }
}

function pushTableSpans(
  tbl: PptxTable,
  pushSpan: (text: string, x: number, y: number, w: number, h: number, fontSize: number) => void,
): void {
  const { colXs, colWs, rowYs, rowHs } = resolvePptxTableGeometry(tbl);
  for (let r = 0; r < tbl.rows.length; r++) {
    const row = tbl.rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      pushSpan(
        row[c] ?? "",
        colXs[c] ?? tbl.x,
        rowYs[r] ?? tbl.y,
        colWs[c] ?? tbl.width,
        rowHs[r] ?? tbl.height,
        11,
      );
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
    for (const line of layoutPptxTextBoxLines(box)) {
      pushSpan(
        line.text,
        line.x,
        line.y,
        Math.max(1, line.width),
        line.height,
        line.runs[0]?.fontSize ?? 14,
      );
    }
  }
  for (const tbl of slide.tables) pushTableSpans(tbl, pushSpan);
  for (const ch of slide.charts ?? []) {
    if (ch.chart.title) pushSpan(ch.chart.title, ch.x, ch.y, ch.width, 18, 12);
  }
  return { spans, fullText };
}

async function getBitmap(
  mediaPath: string,
  pres: PptxParsedPresentation,
  cache: Map<string, ImageBitmap | null>,
): Promise<ImageBitmap | null> {
  const { bitmap } = await decodeOfficeImageBitmap(mediaPath, pres.media.get(mediaPath), cache);
  return bitmap;
}

export async function renderPptxSlideToCanvas(
  slide: PptxSlide,
  pres: PptxParsedPresentation,
  canvas: HTMLCanvasElement,
  options: RenderOptions,
  bitmapCache: Map<string, ImageBitmap | null>,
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
    else drawMissingImagePlaceholder(ctx, img.x, img.y, img.width, img.height, img.mediaPath);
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
