import type { RenderOptions, TextSpan } from "../../types.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImageBitmap, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { drawPptxTable, pushPptxTableSpans } from "./pptx-table-render.js";
import type {
  PptxConnector,
  PptxLayerElement,
  PptxParsedPresentation,
  PptxSlide,
  PptxTextBox,
} from "./pptx-types.js";
import { layoutPptxTextBoxLines } from "./pptx-wrap.js";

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

function transformLineRect(
  x: number,
  y: number,
  w: number,
  h: number,
  box: PptxTextBox,
): { x: number; y: number; w: number; h: number } {
  if (!box.rot && !box.flipH && !box.flipV) return { x, y, w, h };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const rad = ((box.rot ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = box.flipH ? -1 : 1;
  const sy = box.flipV ? -1 : 1;
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of corners) {
    const dx = ((px ?? 0) - cx) * sx;
    const dy = ((py ?? 0) - cy) * sy;
    const rx = cx + dx * cos - dy * sin;
    const ry = cy + dx * sin + dy * cos;
    minX = Math.min(minX, rx);
    minY = Math.min(minY, ry);
    maxX = Math.max(maxX, rx);
    maxY = Math.max(maxY, ry);
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

export function buildPptxSlideSpans(
  slide: PptxSlide,
  slideW: number,
  slideH: number,
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = "";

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
      const r = transformLineRect(line.x, line.y, Math.max(1, line.width), line.height, box);
      pushSpan(
        line.text,
        r.x,
        r.y,
        r.w,
        r.h,
        line.runs[0]?.fontSize ?? 14,
        Boolean(line.softWrap && !line.droppedSpaceBefore),
      );
    }
  }
  for (const tbl of slide.tables) pushPptxTableSpans(tbl, pushSpan);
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

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  angle: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(tipX, tipY);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.5);
  ctx.lineTo(-size, size * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawConnector(ctx: CanvasRenderingContext2D, conn: PptxConnector): void {
  withBoxTransform(ctx, conn, () => {
    const x1 = conn.x;
    const y1 = conn.y;
    const x2 = conn.x + conn.width;
    const y2 = conn.y + conn.height;
    ctx.save();
    ctx.strokeStyle = conn.strokeColor;
    ctx.lineWidth = conn.strokeWidth;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const arrowSz = Math.max(6, conn.strokeWidth * 3.2);
    if (conn.tailEnd) drawArrowHead(ctx, x2, y2, ang, arrowSz, conn.strokeColor);
    if (conn.headEnd) drawArrowHead(ctx, x1, y1, ang + Math.PI, arrowSz, conn.strokeColor);
  });
}

function drawElement(
  ctx: CanvasRenderingContext2D,
  el: PptxLayerElement,
  bitmapByPath: Map<string, ImageBitmap | null>,
  fontStack: string,
): void {
  if (el.kind === "textBox") {
    withBoxTransform(ctx, el.item, () => drawTextBox(ctx, el.item, fontStack));
  } else if (el.kind === "connector") {
    drawConnector(ctx, el.item);
  } else if (el.kind === "image") {
    const bmp = bitmapByPath.get(el.item.mediaPath);
    const crop = el.item.srcRect;
    withBoxTransform(ctx, el.item, () => {
      if (bmp && crop) {
        const sx = bmp.width * crop.l;
        const sy = bmp.height * crop.t;
        const sw = Math.max(1, bmp.width * (1 - crop.l - crop.r));
        const sh = Math.max(1, bmp.height * (1 - crop.t - crop.b));
        ctx.drawImage(bmp, sx, sy, sw, sh, el.item.x, el.item.y, el.item.width, el.item.height);
      } else if (bmp) {
        ctx.drawImage(bmp, el.item.x, el.item.y, el.item.width, el.item.height);
      } else
        drawMissingImagePlaceholder(
          ctx,
          el.item.x,
          el.item.y,
          el.item.width,
          el.item.height,
          el.item.mediaPath,
        );
    });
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
): void {
  for (const img of slide.images)
    drawElement(ctx, { kind: "image", item: img }, bitmapByPath, fontStack);
  for (const tbl of slide.tables) drawPptxTable(ctx, tbl, fontStack);
  for (const ch of slide.charts ?? []) {
    renderOoxmlChartToCanvas(ctx, ch.chart, {
      x: ch.x,
      y: ch.y,
      width: ch.width,
      height: ch.height,
    });
  }
  for (const conn of slide.connectors ?? []) drawConnector(ctx, conn);
  for (const box of slide.textBoxes)
    withBoxTransform(ctx, box, () => drawTextBox(ctx, box, fontStack));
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

  const bitmapByPath = new Map<string, ImageBitmap | null>();
  await Promise.all(
    slide.images.map(async (img) => {
      if (!bitmapByPath.has(img.mediaPath)) {
        bitmapByPath.set(img.mediaPath, await getBitmap(img.mediaPath, pres, bitmapCache));
      }
    }),
  );
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";

  ctx.save();
  ctx.fillStyle = slide.backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(options.scale * dpr, options.scale * dpr);
  ctx.translate(-pres.slideWidthPt / 2, -pres.slideHeightPt / 2);

  if (slide.elements?.length) {
    for (const el of slide.elements) drawElement(ctx, el, bitmapByPath, fontStack);
  } else {
    drawLegacySlideOrder(ctx, slide, bitmapByPath, fontStack);
  }
  ctx.restore();
}
