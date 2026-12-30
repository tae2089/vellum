import {
  type Annotation,
  type AnnotationColor,
  type Rotation,
  resolveStrokeWidthPt,
} from "@vellum-sdk/core";
import { toDisplayPoint, toDisplayRect } from "./annotation-geometry.js";

export function rgba(color: AnnotationColor, alphaOverride?: number): string {
  const alpha = alphaOverride ?? color.a / 255;
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(3)})`;
}

function breakLongToken(
  measure: (s: string) => number,
  token: string,
  safeMax: number,
  out: string[],
): string {
  let current = "";
  for (const ch of Array.from(token)) {
    const candidate = current + ch;
    if (current && measure(candidate) > safeMax) {
      out.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  return current;
}

function wrapParagraph(
  measure: (s: string) => number,
  paragraph: string,
  safeMax: number,
  out: string[],
): void {
  if (!paragraph) {
    out.push("");
    return;
  }
  const tokens = paragraph.match(/\S+|\s+/g) ?? [paragraph];
  let current = "";
  for (const token of tokens) {
    const isSpace = /^\s+$/.test(token);
    if (!current && isSpace) continue;
    const candidate = current + token;
    if (measure(candidate) <= safeMax) {
      current = candidate;
      continue;
    }
    if (current) {
      out.push(current.trimEnd());
      current = "";
    }
    if (isSpace) continue;
    current = measure(token) <= safeMax ? token : breakLongToken(measure, token, safeMax, out);
  }
  out.push(current.trimEnd());
}

/**
 * Wraps explicit paragraphs into visual lines matching box width, breaking on
 * word boundaries first and falling back to character-level breaks for long
 * unspaced English or CJK runs (#729).
 */
export function wrapTextLines(
  measure: (s: string) => number,
  text: string,
  maxWidth: number,
): string[] {
  const safeMax = Math.max(10, maxWidth);
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    wrapParagraph(measure, paragraph, safeMax, out);
  }
  return out;
}

export function drawMultilineText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  fontSizePx: number,
): void {
  const lineHeight = fontSizePx * 1.25;
  const measure =
    typeof ctx.measureText === "function"
      ? (s: string) => ctx.measureText(s).width
      : (s: string) => s.length * fontSizePx * 0.6;
  const lines = wrapTextLines(measure, text, maxWidth);
  ctx.textBaseline = "top";
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i] ?? "", x, y + i * lineHeight);
  }
}

/** Match the visible area of .annot-freetext, including border and padding. */
export function drawTextBox(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fontSize: number,
  scale: number,
): void {
  if (width <= 2 * scale || height <= 2 * scale) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + scale, y + scale, width - 2 * scale, height - 2 * scale);
  ctx.clip();
  const px = Math.max(6, fontSize || 13) * scale;
  ctx.font = `${px.toFixed(2)}px system-ui, -apple-system, sans-serif`;
  drawMultilineText(ctx, text, x + 5 * scale, y + 3 * scale, width - 10 * scale, px);
  ctx.restore();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  headLen: number,
  color: string,
): void {
  const angle = Math.atan2(toY - fromY, toX - fromX);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(
    toX - headLen * Math.cos(angle - Math.PI / 6),
    toY - headLen * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    toX - headLen * Math.cos(angle + Math.PI / 6),
    toY - headLen * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
}

function normalizedShapeLineWidth(
  strokeWidth: number,
  w: number,
  h: number,
  rotation: Rotation,
  scale: number,
): number {
  const safeScale = scale > 0 ? scale : 1;
  const pageWidth = (rotation === 90 || rotation === 270 ? h : w) / safeScale;
  return Math.max(1.5, resolveStrokeWidthPt(strokeWidth, pageWidth) * safeScale);
}

export function drawArrowAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale = 1,
): void {
  if (annot.kind.type !== "arrow") return;
  const s = toDisplayPoint(annot.kind.start, rotation);
  const e = toDisplayPoint(annot.kind.end, rotation);
  const sx = s.x * w;
  const sy = s.y * h;
  const ex = e.x * w;
  const ey = e.y * h;
  const color = rgba(annot.color);
  const lineW = normalizedShapeLineWidth(annot.kind.strokeWidth, w, h, rotation, scale);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineW;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  drawArrowHead(ctx, sx, sy, ex, ey, Math.max(8, lineW * 4), color);
}

export function drawPolygonAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale = 1,
): void {
  if (annot.kind.type !== "polygon" || annot.kind.vertices.length < 2) return;
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = normalizedShapeLineWidth(annot.kind.strokeWidth, w, h, rotation, scale);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  const first = toDisplayPoint(annot.kind.vertices[0], rotation);
  ctx.moveTo(first.x * w, first.y * h);
  for (let i = 1; i < annot.kind.vertices.length; i++) {
    const pt = toDisplayPoint(annot.kind.vertices[i], rotation);
    ctx.lineTo(pt.x * w, pt.y * h);
  }
  if (annot.kind.closed !== false) ctx.closePath();
  ctx.stroke();
}

function drawScallopEdge(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  step: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return;
  const count = Math.max(1, Math.round(dist / step));
  const nx = dy / dist;
  const ny = -dx / dist;
  const bump = Math.min(step * 0.42, (dist / count) * 0.45);
  for (let i = 0; i < count; i++) {
    const sx = x1 + (dx * i) / count;
    const sy = y1 + (dy * i) / count;
    const ex = x1 + (dx * (i + 1)) / count;
    const ey = y1 + (dy * (i + 1)) / count;
    const cx = (sx + ex) / 2 + nx * bump;
    const cy = (sy + ey) / 2 + ny * bump;
    ctx.quadraticCurveTo(cx, cy, ex, ey);
  }
}

export function drawCloudAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale = 1,
): void {
  if (annot.kind.type !== "cloud") return;
  const r = toDisplayRect(annot.rect, rotation);
  const x = r.x * w;
  const y = r.y * h;
  const rw = r.width * w;
  const rh = r.height * h;
  const step = Math.max(8, Math.min(20, Math.min(rw, rh) * 0.25));
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = normalizedShapeLineWidth(annot.kind.strokeWidth, w, h, rotation, scale);
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x, y);
  drawScallopEdge(ctx, x, y, x + rw, y, step);
  drawScallopEdge(ctx, x + rw, y, x + rw, y + rh, step);
  drawScallopEdge(ctx, x + rw, y + rh, x, y + rh, step);
  drawScallopEdge(ctx, x, y + rh, x, y, step);
  ctx.closePath();
  ctx.stroke();
}

export function drawNoteAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
): void {
  if (annot.kind.type !== "note") return;
  const r = toDisplayRect(annot.rect, rotation);
  const x = r.x * w;
  const y = r.y * h;
  const rw = Math.max(14, r.width * w);
  const rh = Math.max(14, r.height * h);
  const fold = Math.min(rw, rh) * 0.26;
  ctx.fillStyle = "#fef08a";
  ctx.strokeStyle = rgba(annot.color);
  ctx.lineWidth = Math.max(1.5, Math.min(rw, rh) * 0.08);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + rw - fold, y);
  ctx.lineTo(x + rw, y + fold);
  ctx.lineTo(x + rw, y + rh);
  ctx.lineTo(x, y + rh);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + rw - fold, y);
  ctx.lineTo(x + rw - fold, y + fold);
  ctx.lineTo(x + rw, y + fold);
  ctx.stroke();
  const pad = Math.max(2, rw * 0.18);
  ctx.beginPath();
  ctx.moveTo(x + pad, y + rh * 0.45);
  ctx.lineTo(x + rw - pad, y + rh * 0.45);
  ctx.moveTo(x + pad, y + rh * 0.68);
  ctx.lineTo(x + rw - pad * 1.4, y + rh * 0.68);
  ctx.stroke();
}

export function drawCalloutAnnotation(
  ctx: CanvasRenderingContext2D,
  annot: Annotation,
  w: number,
  h: number,
  rotation: Rotation,
  scale = 1,
): void {
  if (annot.kind.type !== "callout") return;
  const r = toDisplayRect(annot.rect, rotation);
  const x = r.x * w;
  const y = r.y * h;
  const rw = r.width * w;
  const rh = r.height * h;
  const anchor = toDisplayPoint(annot.kind.anchor, rotation);
  const knee = toDisplayPoint(annot.kind.knee, rotation);
  const ax = anchor.x * w;
  const ay = anchor.y * h;
  const kx = knee.x * w;
  const ky = knee.y * h;
  const boxEdgeX = Math.max(x, Math.min(x + rw, kx));
  const boxEdgeY = Math.max(y, Math.min(y + rh, ky));
  const color = rgba(annot.color);
  const lineW = Math.max(1.5, h * 0.002);

  ctx.strokeStyle = color;
  ctx.lineWidth = lineW;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(kx, ky);
  ctx.lineTo(boxEdgeX, boxEdgeY);
  ctx.stroke();
  drawArrowHead(ctx, kx, ky, ax, ay, Math.max(7, lineW * 4), color);

  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  ctx.fillRect(x, y, rw, rh);
  ctx.strokeRect(x, y, rw, rh);

  ctx.fillStyle = color;
  drawTextBox(ctx, annot.kind.text, x, y, rw, rh, 13, scale);
}
