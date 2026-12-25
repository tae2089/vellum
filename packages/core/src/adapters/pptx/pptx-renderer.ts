import type { RenderOptions, TextSpan } from "../../types.js";
import { renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImageBitmap, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import type {
  PptxConnector,
  PptxLayerElement,
  PptxParsedPresentation,
  PptxSlide,
  PptxTable,
  PptxTextBox,
} from "./pptx-types.js";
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
    withBoxTransform(ctx, el.item, () => {
      if (bmp) ctx.drawImage(bmp, el.item.x, el.item.y, el.item.width, el.item.height);
      else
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
    drawTable(ctx, el.item, fontStack);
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
  for (const tbl of slide.tables) drawTable(ctx, tbl, fontStack);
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
