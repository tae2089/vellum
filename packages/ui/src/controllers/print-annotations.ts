import { type Annotation, isSafeAnnotationImageDataUrl, type Rotation } from "@vellum/core";
import { markupLine, toDisplayPoint, toDisplayRect } from "./annotation-geometry.js";
import {
  drawArrowAnnotation,
  drawCalloutAnnotation,
  drawCloudAnnotation,
  drawNoteAnnotation,
  drawPolygonAnnotation,
  drawTextBox,
  rgba,
} from "./print-annotation-shapes.js";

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
      ctx.fillStyle = rgba(annot.color);
      ctx.fillRect(x, y, rw, rh);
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
  if (isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)) {
    const img = await loadImage(annot.kind.imageDataUrl);
    if (img) {
      ctx.drawImage(img, x, y, rw, rh);
      return;
    }
  }
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = Math.max(2, h * 0.003);
  ctx.strokeRect(x, y, rw, rh);
  ctx.fillStyle = rgba(annot.color);
  ctx.font = `bold ${Math.max(10, rh * 0.45).toFixed(1)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(annot.kind.label, x + rw / 2, y + rh / 2);
  ctx.textAlign = "start";
}

function drawFreeTextOrWatermark(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): boolean {
  const r = toDisplayRect(annot.rect, rotation);
  const x = r.x * w;
  const y = r.y * h;
  const rw = r.width * w;
  const rh = r.height * h;
  if (annot.kind.type === "freeText") {
    ctx.fillStyle = rgba(annot.color);
    drawTextBox(ctx, annot.kind.text, x, y, rw, rh, annot.kind.fontSize, scale);
    return true;
  }
  if (annot.kind.type === "watermark") {
    ctx.save();
    ctx.translate(x + rw / 2, y + rh / 2);
    ctx.rotate((annot.kind.rotationDeg * Math.PI) / 180);
    ctx.fillStyle = rgba(annot.color, annot.kind.opacity);
    ctx.font = `bold ${Math.max(18, Math.min(w, h) * 0.08).toFixed(1)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(annot.kind.text, 0, 0);
    ctx.restore();
    return true;
  }
  return false;
}

function drawInkAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
): void {
  if (annot.kind.type !== "ink") return;
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = Math.max(1.5, annot.kind.strokeWidth * w);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const stroke of annot.kind.strokes) {
    if (stroke.length < 2) continue;
    ctx.beginPath();
    const p0 = toDisplayPoint(stroke[0], rotation);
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
): void {
  const r = toDisplayRect(annot.rect, rotation);
  if (annot.kind.type === "rectangle") {
    if (annot.kind.fill) {
      ctx.fillStyle = rgba(annot.kind.fill, 0.25);
      ctx.fillRect(r.x * w, r.y * h, r.width * w, r.height * h);
    }
    ctx.strokeStyle = rgba(annot.color);
    ctx.lineWidth = Math.max(1.5, annot.kind.strokeWidth * w);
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
): Promise<boolean> {
  switch (annot.kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      drawMarkup(ctx, annot, w, h, rotation, scale);
      return true;
    case "rectangle":
    case "redact":
      drawRectOrRedact(ctx, annot, w, h, rotation);
      return true;
    case "ink":
      drawInkAnnotation(ctx, annot, w, h, rotation);
      return true;
    case "arrow":
      drawArrowAnnotation(ctx, annot, w, h, rotation);
      return true;
    case "polygon":
      drawPolygonAnnotation(ctx, annot, w, h, rotation);
      return true;
    case "cloud":
      drawCloudAnnotation(ctx, annot, w, h, rotation);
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
    case "signature": {
      if (!isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)) return false;
      const img = await loadImage(annot.kind.imageDataUrl);
      if (!img) return false;
      const r = toDisplayRect(annot.rect, rotation);
      ctx.drawImage(img, r.x * w, r.y * h, r.width * w, r.height * h);
      return true;
    }
    default:
      return drawFreeTextOrWatermark(ctx, annot, w, h, rotation, scale);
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
): Promise<PrintAnnotationsResult> {
  let drawnCount = 0;
  const skippedTypes: string[] = [];
  for (const annot of annotations) {
    if (annot.inReplyTo) continue;
    ctx.save();
    const drawn = await drawSingleAnnotation(ctx, annot, w, h, rotation, scale);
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
