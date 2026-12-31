import {
  type Annotation,
  hasRenderedSignature,
  isSafeAnnotationImageDataUrl,
  layoutFreeText,
  type Rotation,
  resolveStrokeWidthPt,
} from "@vellum-sdk/core";
import {
  markupLine,
  signatureRotation,
  toDisplayPoint,
  toDisplayRect,
} from "./annotation-geometry.js";
import {
  drawArrowAnnotation,
  drawCalloutAnnotation,
  drawCloudAnnotation,
  drawNoteAnnotation,
  drawPolygonAnnotation,
  rgba,
} from "./print-annotation-shapes.js";

const annotationFont = 'Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawMarkup(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): void {
  if (
    annot.kind.type !== "highlight" &&
    annot.kind.type !== "underline" &&
    annot.kind.type !== "strikeOut"
  ) {
    return;
  }
  const quads = annot.kind.quads.length > 0 ? annot.kind.quads : [annot.rect];
  for (const quad of quads) {
    const r = toDisplayRect(quad, rotation);
    const x = r.x * w;
    const y = r.y * h;
    const rw = r.width * w;
    const rh = r.height * h;
    if (annot.kind.type === "highlight") {
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = rgba(annot.color);
      ctx.fillRect(x, y, rw, rh);
      ctx.globalCompositeOperation = "source-over";
    } else {
      const { vertical, offset, thickness } = markupLine(annot.kind.type, rotation, scale);
      const size = Math.min(thickness, vertical ? rw : rh);
      ctx.fillStyle = rgba(annot.color);
      if (vertical) ctx.fillRect(x + (rw - size) * offset, y, size, rh);
      else ctx.fillRect(x, y + (rh - size) * offset, rw, size);
    }
  }
}

async function drawStampAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
): Promise<void> {
  if (annot.kind.type !== "stamp") return;
  const r = toDisplayRect(annot.rect, rotation);
  const x = r.x * w;
  const y = r.y * h;
  const rw = r.width * w;
  const rh = r.height * h;
  const angleDeg = annot.kind.rotationDeg ?? -6;
  ctx.save();
  ctx.translate(x + rw / 2, y + rh / 2);
  ctx.rotate((angleDeg * Math.PI) / 180);
  if (isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)) {
    const img = await loadImage(annot.kind.imageDataUrl);
    if (img) {
      ctx.drawImage(img, -rw / 2, -rh / 2, rw, rh);
      ctx.restore();
      return;
    }
  }
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = Math.max(2, h * 0.003);
  ctx.strokeRect(-rw / 2, -rh / 2, rw, rh);
  ctx.fillStyle = rgba(annot.color);
  ctx.font = `bold ${Math.max(10, rh * 0.45).toFixed(1)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(annot.kind.label, 0, 0);
  ctx.textAlign = "start";
  ctx.restore();
}

function drawFreeText(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): void {
  const { kind, rect } = annot;
  if (kind.type !== "freeText") return;
  // Lay out the note in its original axes. Turning its origin and canvas
  // together keeps a quarter turn from wrapping to the short edge.
  const swapped = rotation === 90 || rotation === 270;
  const width = rect.width * (swapped ? h : w);
  const height = rect.height * (swapped ? w : h);
  if (width <= 2 * scale || height <= 2 * scale) return;
  const origin = toDisplayPoint(rect, rotation);
  const layout = layoutFreeText(kind.text, width / scale, kind.fontSize);
  ctx.translate(origin.x * w, origin.y * h);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.beginPath();
  ctx.rect(scale, scale, width - 2 * scale, height - 2 * scale);
  ctx.clip();
  ctx.fillStyle = rgba(annot.color);
  ctx.font = `${layout.size * scale}px ${annotationFont}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const [index, line] of layout.lines.entries()) {
    if ((layout.insetY + index * layout.lineHeight) * scale >= height) break;
    if (line) ctx.fillText(line, layout.insetX * scale, layout.baselines[index] * scale);
  }
}

function drawWatermark(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): void {
  const { kind } = annot;
  if (kind.type !== "watermark") return;
  const text = kind.text.trim().replace(/[ \t\r\n]+/g, " ");
  if (!text) return;
  const size = Math.max(24 * scale, Math.min(72 * scale, Math.min(w, h) * 0.08));
  // Like the overlay, a watermark fills the page even with a legacy rectangle.
  ctx.translate(w / 2, h / 2);
  ctx.rotate(((kind.rotationDeg + rotation) * Math.PI) / 180);
  ctx.fillStyle = rgba(annot.color, Math.max(0.05, Math.min(1, kind.opacity)));
  ctx.font = `700 ${size}px ${annotationFont}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, 0);
}

function drawInkAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): void {
  if (annot.kind.type !== "ink") return;
  const pageWidth = (rotation === 90 || rotation === 270 ? h : w) / scale;
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = resolveStrokeWidthPt(annot.kind.strokeWidth, pageWidth) * scale;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const stroke of annot.kind.strokes) {
    if (!stroke.length) continue;
    ctx.beginPath();
    const p0 = toDisplayPoint(stroke[0], rotation);
    if (stroke.length === 1) {
      ctx.fillStyle = ctx.strokeStyle;
      ctx.arc(p0.x * w, p0.y * h, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.moveTo(p0.x * w, p0.y * h);
    for (let i = 1; i < stroke.length; i++) {
      const pi = toDisplayPoint(stroke[i], rotation);
      ctx.lineTo(pi.x * w, pi.y * h);
    }
    ctx.stroke();
  }
}

function drawRectOrRedact(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): void {
  const r = toDisplayRect(annot.rect, rotation);
  if (annot.kind.type === "rectangle") {
    if (annot.kind.fill) {
      ctx.fillStyle = rgba(annot.kind.fill, 0.25);
      ctx.fillRect(r.x * w, r.y * h, r.width * w, r.height * h);
    }
    const pageWidth = (rotation === 90 || rotation === 270 ? h : w) / scale;
    ctx.strokeStyle = rgba(annot.color);
    ctx.lineWidth = Math.max(1.5, resolveStrokeWidthPt(annot.kind.strokeWidth, pageWidth) * scale);
    ctx.strokeRect(r.x * w, r.y * h, r.width * w, r.height * h);
    return;
  }
  if (annot.kind.type === "redact") {
    if (annot.kind.applied) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(r.x * w, r.y * h, r.width * w, r.height * h);
    } else {
      ctx.strokeStyle = "#dc2626";
      ctx.lineWidth = Math.max(1.5, w * 0.002);
      ctx.strokeRect(r.x * w, r.y * h, r.width * w, r.height * h);
    }
  }
}

async function drawSingleAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
  pageRotation: Rotation,
): Promise<boolean> {
  switch (annot.kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      drawMarkup(ctx, annot, w, h, rotation, scale);
      return true;
    case "rectangle":
    case "redact":
      drawRectOrRedact(ctx, annot, w, h, rotation, scale);
      return true;
    case "ink":
      drawInkAnnotation(ctx, annot, w, h, rotation, scale);
      return true;
    case "arrow":
      drawArrowAnnotation(ctx, annot, w, h, rotation, scale);
      return true;
    case "polygon":
      drawPolygonAnnotation(ctx, annot, w, h, rotation, scale);
      return true;
    case "cloud":
      drawCloudAnnotation(ctx, annot, w, h, rotation, scale);
      return true;
    case "note":
      drawNoteAnnotation(ctx, annot, w, h, rotation);
      return true;
    case "callout":
      drawCalloutAnnotation(ctx, annot, w, h, rotation, scale);
      return true;
    case "stamp":
      await drawStampAnnotation(ctx, annot, w, h, rotation);
      return true;
    case "freeText":
      drawFreeText(ctx, annot, w, h, rotation, scale);
      return true;
    case "watermark":
      drawWatermark(ctx, annot, w, h, rotation, scale);
      return true;
    case "signature": {
      if (hasRenderedSignature(annot)) return true;
      if (!isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)) return false;
      const img = await loadImage(annot.kind.imageDataUrl);
      if (!img) return false;
      const r = toDisplayRect(annot.rect, rotation);
      const { angle, swapped } = signatureRotation(rotation, pageRotation);
      const width = swapped ? r.height * h : r.width * w;
      const height = swapped ? r.width * w : r.height * h;
      ctx.translate((r.x + r.width / 2) * w, (r.y + r.height / 2) * h);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.drawImage(img, -width / 2, -height / 2, width, height);
      return true;
    }
    default:
      return false;
  }
}

export interface PrintAnnotationsResult {
  drawnCount: number;
  skippedTypes: string[];
}

/**
 * Composites visible non-reply annotations onto a rendered print canvas so printed
 * pages match the viewer screen (#557, #647).
 */
export async function drawAnnotationsOnCanvas(
  ctx: CanvasRenderingContext2D,
  annotations: readonly Annotation[],
  w: number,
  h: number,
  rotation: Rotation,
  scale = 1,
  pageRotation: Rotation = 0,
): Promise<PrintAnnotationsResult> {
  let drawnCount = 0;
  const skippedTypes: string[] = [];
  for (const annot of annotations) {
    if (annot.inReplyTo) continue;
    ctx.save();
    const drawn = await drawSingleAnnotation(ctx, annot, w, h, rotation, scale, pageRotation);
    ctx.restore();
    if (drawn) {
      drawnCount += 1;
    } else {
      const kindType = String((annot.kind as { type?: string }).type ?? "unknown");
      if (!skippedTypes.includes(kindType)) skippedTypes.push(kindType);
    }
  }
  if (skippedTypes.length > 0 && typeof console !== "undefined") {
    console.warn(`[vellum] Some annotations could not be printed: ${skippedTypes.join(", ")}`);
  }
  return { drawnCount, skippedTypes };
}
