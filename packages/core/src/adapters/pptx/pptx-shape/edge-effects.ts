import type { PptxImage, PptxTextBox } from "../pptx-types.js";
import { softenEdge } from "./edge-effect-mask.js";

const MAX_EFFECT_PIXELS = 1_048_576;
const MAX_EFFECT_SIDE = 2048;
const MAX_RADIUS_PX = 128;

type Box = PptxTextBox | PptxImage;
interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

function layerRegion(
  ctx: CanvasRenderingContext2D,
  box: Box,
  matrix: DOMMatrix,
  scale: number,
  radius: number,
): Region {
  const { a, b, c, d, e, f } = matrix;
  const { x, y, width, height } = box;
  const cx = a * (x + width / 2) + c * (y + height / 2) + e;
  const cy = b * (x + width / 2) + d * (y + height / 2) + f;
  const shadow = "shadow" in box ? box.shadow : undefined;
  const line = box.strokeColor ? (box.strokeWidth ?? 1) : 0;
  const shadowReach = shadow ? Math.hypot(shadow.offsetX, shadow.offsetY) + shadow.blur * 3 : 0;
  const padding = Math.ceil(Math.min(256, (line * 5 + shadowReach) * scale) + radius * 2 + 2);
  const halfW = (Math.abs(a * width) + Math.abs(c * height)) / 2;
  const halfH = (Math.abs(b * width) + Math.abs(d * height)) / 2;
  const left = Math.max(-padding, Math.floor(cx - halfW - padding));
  const top = Math.max(-padding, Math.floor(cy - halfH - padding));
  const right = Math.min(ctx.canvas.width + padding, Math.ceil(cx + halfW + padding));
  const bottom = Math.min(ctx.canvas.height + padding, Math.ceil(cy + halfH + padding));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function makeLayer(region: Region, soft: boolean) {
  const { width, height } = region;
  if (!(width > 0 && height > 0 && Number.isFinite(width * height))) return;
  const scale = Math.min(
    1,
    Math.sqrt(MAX_EFFECT_PIXELS / (width * height)),
    MAX_EFFECT_SIDE / Math.max(width, height),
  );
  const w = Math.max(1, Math.floor(width * scale));
  const h = Math.max(1, Math.floor(height * scale));
  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(w, h)
      : globalThis.document?.createElement("canvas");
  if (!canvas) return;
  canvas.width = w;
  canvas.height = h;
  // Both implementations have the same 2D drawing operations used by the layer callback.
  const ctx = canvas.getContext("2d", {
    willReadFrequently: soft,
  }) as CanvasRenderingContext2D | null;
  if (ctx) return { canvas, ctx, sx: w / width, sy: h / height };
}

function paintGlow(
  ctx: CanvasRenderingContext2D,
  canvas: CanvasImageSource,
  region: Region,
  color: string,
  radius: number,
): void {
  // Canvas shadows use device coordinates. Place the source fully offscreen and cast only its halo.
  const offset = Math.max(0, region.x + region.width) + 2;
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = radius;
  ctx.shadowOffsetX = offset;
  ctx.shadowOffsetY = 0;
  ctx.drawImage(canvas, region.x - offset, region.y, region.width, region.height);
  ctx.restore();
}

/** Applies a halo and/or inward feather to the painted silhouette in the active slide transform. */
export function paintPptxEdgeEffects(
  ctx: CanvasRenderingContext2D,
  box: Box,
  draw: (target: CanvasRenderingContext2D) => void,
): void {
  const effects = box.edgeEffects;
  if (!effects || typeof ctx.getTransform !== "function") {
    draw(ctx);
    return;
  }
  const matrix = ctx.getTransform();
  const scale = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d));
  const glow = Math.min(MAX_RADIUS_PX, (effects.glow?.radius ?? 0) * scale);
  const soft = Math.min(MAX_RADIUS_PX, (effects.softEdge ?? 0) * scale);
  const radius = Math.max(glow, soft);
  const region = layerRegion(ctx, box, matrix, scale, radius);
  const layer = radius > 0 ? makeLayer(region, soft > 0) : undefined;
  if (!layer) {
    draw(ctx);
    return;
  }
  const { canvas, ctx: target, sx, sy } = layer;
  target.setTransform(
    matrix.a * sx,
    matrix.b * sy,
    matrix.c * sx,
    matrix.d * sy,
    (matrix.e - region.x) * sx,
    (matrix.f - region.y) * sy,
  );
  target.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
  target.imageSmoothingQuality = ctx.imageSmoothingQuality;
  draw(target);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (effects.glow && glow > 0) paintGlow(ctx, canvas, region, effects.glow.color, glow);
  if (soft > 0) {
    const mask = target.getImageData(0, 0, canvas.width, canvas.height);
    softenEdge(mask, soft * Math.min(sx, sy));
    target.putImageData(mask, 0, 0);
  }
  ctx.drawImage(canvas, region.x, region.y, region.width, region.height);
  ctx.restore();
}
