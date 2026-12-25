import {
  type Annotation,
  type AnnotationColor,
  isSafeAnnotationImageDataUrl,
  type Rotation,
} from "@vellum/core";
import { toDisplayPoint, toDisplayRect } from "./annotation-geometry.js";

function rgba(color: AnnotationColor, alphaOverride?: number): string {
  const alpha = alphaOverride ?? color.a / 255;
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(3)})`;
}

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
      ctx.strokeStyle = rgba(annot.color);
      ctx.lineWidth = Math.max(1.5, h * 0.0025);
      const lineY = annot.kind.type === "underline" ? y + rh : y + rh / 2;
      ctx.beginPath();
      ctx.moveTo(x, lineY);
      ctx.lineTo(x + rw, lineY);
      ctx.stroke();
    }
  }
}

function drawTextOrBadge(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
): void {
  const r = toDisplayRect(annot.rect, rotation);
  const x = r.x * w;
  const y = r.y * h;
  const rw = r.width * w;
  const rh = r.height * h;
  if (annot.kind.type === "freeText" || annot.kind.type === "callout") {
    const fontSize = annot.kind.type === "freeText" ? annot.kind.fontSize : 13;
    const px = Math.max(8, (fontSize / 792) * h);
    ctx.fillStyle = rgba(annot.color);
    ctx.font = `${px.toFixed(1)}px system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = "top";
    ctx.fillText(annot.kind.text, x + 2, y + 2, Math.max(10, rw - 4));
  } else if (annot.kind.type === "stamp") {
    ctx.strokeStyle = rgba(annot.color);
    ctx.lineWidth = Math.max(2, h * 0.003);
    ctx.strokeRect(x, y, rw, rh);
    ctx.fillStyle = rgba(annot.color);
    ctx.font = `bold ${Math.max(10, rh * 0.45).toFixed(1)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(annot.kind.label, x + rw / 2, y + rh / 2);
    ctx.textAlign = "start";
  } else if (annot.kind.type === "watermark") {
    ctx.save();
    ctx.translate(x + rw / 2, y + rh / 2);
    ctx.rotate((annot.kind.rotationDeg * Math.PI) / 180);
    ctx.fillStyle = rgba(annot.color, annot.kind.opacity);
    ctx.font = `bold ${Math.max(18, Math.min(w, h) * 0.08).toFixed(1)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(annot.kind.text, 0, 0);
    ctx.restore();
  }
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
): Promise<void> {
  switch (annot.kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      drawMarkup(ctx, annot, w, h, rotation);
      return;
    case "rectangle":
    case "redact":
      drawRectOrRedact(ctx, annot, w, h, rotation);
      return;
    case "ink":
      drawInkAnnotation(ctx, annot, w, h, rotation);
      return;
    case "signature": {
      if (!isSafeAnnotationImageDataUrl(annot.kind.imageDataUrl)) return;
      const img = await loadImage(annot.kind.imageDataUrl);
      if (!img) return;
      const r = toDisplayRect(annot.rect, rotation);
      ctx.drawImage(img, r.x * w, r.y * h, r.width * w, r.height * h);
      return;
    }
    default:
      drawTextOrBadge(ctx, annot, w, h, rotation);
  }
}

/**
 * Composites visible non-reply annotations onto a rendered print canvas so printed
 * pages match the viewer screen (#557).
 */
export async function drawAnnotationsOnCanvas(
  ctx: CanvasRenderingContext2D,
  annotations: readonly Annotation[],
  w: number,
  h: number,
  rotation: Rotation,
): Promise<void> {
  for (const annot of annotations) {
    if (annot.inReplyTo) continue;
    ctx.save();
    await drawSingleAnnotation(ctx, annot, w, h, rotation);
    ctx.restore();
  }
}
