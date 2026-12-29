import type { Mesh3d, RgbColor, Vec3 } from "./model3d-adapter.js";
import {
  type RenderFallbackReason,
  renderSimplifiedFallback,
  rotatePoint3d,
} from "./model3d-fallback.js";

export { type RenderFallbackReason, rotatePoint3d };

/** Maximum internal software-raster pixel count per frame (~2560×1920 native 400% DPR 1, #1713). */
export const MAX_RASTER_PIXELS = 5_000_000;

export interface RasterSize {
  width: number;
  height: number;
  capped: boolean;
}

export interface RenderBudget {
  /** Max triangle bounding-box pixel iterations per frame (#1606). */
  maxPixelSteps?: number;
  /** Max faces rasterized per frame before switching to simplified fallback (#1606). */
  maxFaces?: number;
  /** Max wall-clock milliseconds per frame before switching to simplified fallback (#1606). */
  maxFrameMs?: number;
}

export const DEFAULT_RENDER_BUDGET: Required<RenderBudget> = {
  maxPixelSteps: 12_000_000,
  maxFaces: 50_000,
  maxFrameMs: 120,
};

export interface RenderMeshOptions {
  rasterWidth?: number;
  rasterHeight?: number;
  resolutionCapped?: boolean;
  budget?: RenderBudget;
}

export interface RenderMeshStats {
  rasterWidth: number;
  rasterHeight: number;
  resolutionCapped: boolean;
  facesProcessed: number;
  pixelSteps: number;
  elapsedMs: number;
  simplified: boolean;
  fallbackReason?: RenderFallbackReason;
}

/**
 * Computes internal raster resolution scaled by zoom/scale and device pixel ratio,
 * strictly enforcing `maxPixels` on very large zoom factors (#1713).
 */
export function computeRasterSize(
  baseW: number,
  baseH: number,
  scale: number,
  devicePixelRatio = 1,
  maxPixels = MAX_RASTER_PIXELS,
): RasterSize {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const safeMax =
    Number.isFinite(maxPixels) && maxPixels >= 1 ? Math.floor(maxPixels) : MAX_RASTER_PIXELS;
  const rawW = Math.max(1, Math.round(baseW * safeScale * safeDpr));
  const rawH = Math.max(1, Math.round(baseH * safeScale * safeDpr));
  if (rawW * rawH <= safeMax) {
    return { width: rawW, height: rawH, capped: false };
  }
  const factor = Math.sqrt(safeMax / (rawW * rawH));
  let width = Math.max(1, Math.floor(rawW * factor));
  let height = Math.max(1, Math.floor(rawH * factor));
  while (width * height > safeMax && (width > 1 || height > 1)) {
    if (width >= height) width -= 1;
    else height -= 1;
  }
  return { width, height, capped: true };
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function computeFaceColor(p0: Vec3, p1: Vec3, p2: Vec3, faceColor: RgbColor | undefined): RgbColor {
  const ux = p1[0] - p0[0];
  const uy = p1[1] - p0[1];
  const uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0];
  const vy = p2[1] - p0[1];
  const vz = p2[2] - p0[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const shade = Math.max(0.18, Math.min(1, Math.abs(nx * 0.35 + ny * 0.45 + nz * 0.82) / nLen));
  if (faceColor) {
    return [
      Math.round(faceColor[0] * shade),
      Math.round(faceColor[1] * shade),
      Math.round(faceColor[2] * shade),
    ];
  }
  return [
    Math.round(56 + shade * 145),
    Math.round(115 + shade * 115),
    Math.round(190 + shade * 60),
  ];
}

interface RasterTarget {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  zBuf: Float32Array;
  w: number;
  h: number;
  remainingSteps: number;
  stepsUsed: number;
  exceeded: boolean;
}

function writeRasterPixel(
  pixels: Uint8ClampedArray,
  off: number,
  rgb: RgbColor,
  isEdge: boolean,
): void {
  if (isEdge) {
    pixels[off] = Math.round(rgb[0] * 0.48 + 15 * 0.52);
    pixels[off + 1] = Math.round(rgb[1] * 0.48 + 23 * 0.52);
    pixels[off + 2] = Math.round(rgb[2] * 0.48 + 42 * 0.52);
  } else {
    pixels[off] = rgb[0];
    pixels[off + 1] = rgb[1];
    pixels[off + 2] = rgb[2];
  }
  pixels[off + 3] = 255;
}

function rasterizeTriangle(
  target: RasterTarget,
  s0x: number,
  s0y: number,
  z0: number,
  s1x: number,
  s1y: number,
  z1: number,
  s2x: number,
  s2y: number,
  z2: number,
  rgb: RgbColor,
): void {
  const area = (s1x - s0x) * (s2y - s0y) - (s2x - s0x) * (s1y - s0y);
  if (Math.abs(area) < 1e-4) return;
  const minX = Math.max(0, Math.floor(Math.min(s0x, s1x, s2x)));
  const maxX = Math.min(target.w - 1, Math.ceil(Math.max(s0x, s1x, s2x)));
  const minY = Math.max(0, Math.floor(Math.min(s0y, s1y, s2y)));
  const maxY = Math.min(target.h - 1, Math.ceil(Math.max(s0y, s1y, s2y)));
  const boxArea = Math.max(0, maxX - minX + 1) * Math.max(0, maxY - minY + 1);
  if (boxArea === 0) return;
  if (boxArea > target.remainingSteps) {
    target.exceeded = true;
    return;
  }
  const invArea = 1 / area;
  const edgeEps = Math.max(0.001, 1.15 / Math.sqrt(Math.abs(area)));
  const { pixels, zBuf, w } = target;
  for (let py = minY; py <= maxY; py++) {
    const fy = py + 0.5;
    for (let px = minX; px <= maxX; px++) {
      const fx = px + 0.5;
      const w0 = ((s1x - fx) * (s2y - fy) - (s2x - fx) * (s1y - fy)) * invArea;
      const w1 = ((s2x - fx) * (s0y - fy) - (s0x - fx) * (s2y - fy)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
      const z = w0 * z0 + w1 * z1 + w2 * z2;
      const idx = py * w + px;
      if (z <= (zBuf[idx] ?? Number.NEGATIVE_INFINITY)) continue;
      zBuf[idx] = z;
      writeRasterPixel(pixels, idx * 4, rgb, w0 < edgeEps || w1 < edgeEps || w2 < edgeEps);
    }
  }
  target.stepsUsed += boxArea;
  target.remainingSteps -= boxArea;
}

export function flushRasterPixels(
  ctx: CanvasRenderingContext2D,
  pixels: Uint8ClampedArray<ArrayBuffer>,
  rw: number,
  rh: number,
  w: number,
  h: number,
): void {
  if (typeof ImageData === "undefined" && typeof ctx.createImageData !== "function") return;
  const imgData =
    typeof ImageData !== "undefined" ? new ImageData(pixels, rw, rh) : ctx.createImageData(rw, rh);
  if (typeof ImageData === "undefined") imgData.data.set(pixels);
  if (typeof OffscreenCanvas !== "undefined") {
    const off = new OffscreenCanvas(rw, rh);
    const octx = off.getContext("2d");
    if (octx) {
      octx.putImageData(imgData, 0, 0);
      ctx.drawImage(off, 0, 0, w, h);
      return;
    }
  }
  if (typeof document !== "undefined") {
    const off = document.createElement("canvas");
    off.width = rw;
    off.height = rh;
    const octx = off.getContext("2d");
    if (octx) {
      octx.putImageData(imgData, 0, 0);
      ctx.drawImage(off, 0, 0, w, h);
      return;
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

function createRasterTarget(rw: number, rh: number, maxPixelSteps: number): RasterTarget {
  const pixels = new Uint8ClampedArray(rw * rh * 4);
  for (let i = 0; i < rw * rh; i++) {
    const off = i * 4;
    pixels[off] = 15;
    pixels[off + 1] = 23;
    pixels[off + 2] = 42;
    pixels[off + 3] = 255;
  }
  const zBuf = new Float32Array(rw * rh);
  zBuf.fill(Number.NEGATIVE_INFINITY);
  return {
    pixels,
    zBuf,
    w: rw,
    h: rh,
    remainingSteps: maxPixelSteps,
    stepsUsed: 0,
    exceeded: false,
  };
}

function rasterizeAllFaces(
  mesh: Mesh3d,
  transformed: readonly Vec3[],
  target: RasterTarget,
  scale: number,
  maxFrameMs: number,
  startMs: number,
): { facesProcessed: number; fallbackReason?: RenderFallbackReason } {
  const cx = target.w / 2;
  const cy = target.h / 2;
  let facesProcessed = 0;
  for (let i = 0; i < mesh.faces.length; i++) {
    if (i > 0 && i % 64 === 0 && nowMs() - startMs > maxFrameMs) {
      return { facesProcessed, fallbackReason: "time" };
    }
    const face = mesh.faces[i];
    if (!face) continue;
    const p0 = transformed[face[0]];
    const p1 = transformed[face[1]];
    const p2 = transformed[face[2]];
    if (!p0 || !p1 || !p2) continue;
    rasterizeTriangle(
      target,
      cx + p0[0] * scale,
      cy - p0[1] * scale,
      p0[2],
      cx + p1[0] * scale,
      cy - p1[1] * scale,
      p1[2],
      cx + p2[0] * scale,
      cy - p2[1] * scale,
      p2[2],
      computeFaceColor(p0, p1, p2, mesh.faceColors?.[i]),
    );
    if (target.exceeded) return { facesProcessed, fallbackReason: "pixel_steps" };
    facesProcessed += 1;
  }
  return { facesProcessed };
}

/**
 * Software per-pixel Z-buffer rasterizer with per-face material colors (#1697),
 * scaled resolution support (#1713), and per-frame work/time budget fallback (#1606).
 */
export function renderMeshZBuffer(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh3d,
  w: number,
  h: number,
  yaw: number,
  pitch: number,
  zoom: number,
  options?: RenderMeshOptions,
): RenderMeshStats {
  const startMs = nowMs();
  const rw = Math.max(1, Math.round(options?.rasterWidth ?? w));
  const rh = Math.max(1, Math.round(options?.rasterHeight ?? h));
  const resolutionCapped = Boolean(options?.resolutionCapped);
  const maxFaces = options?.budget?.maxFaces ?? DEFAULT_RENDER_BUDGET.maxFaces;
  const maxPixelSteps = options?.budget?.maxPixelSteps ?? DEFAULT_RENDER_BUDGET.maxPixelSteps;
  const maxFrameMs = options?.budget?.maxFrameMs ?? DEFAULT_RENDER_BUDGET.maxFrameMs;

  if (mesh.faces.length > maxFaces) {
    const facesProcessed = renderSimplifiedFallback(ctx, mesh, w, h, yaw, pitch, zoom, "faces");
    return {
      rasterWidth: rw,
      rasterHeight: rh,
      resolutionCapped,
      facesProcessed,
      pixelSteps: 0,
      elapsedMs: nowMs() - startMs,
      simplified: true,
      fallbackReason: "faces",
    };
  }

  const target = createRasterTarget(rw, rh, maxPixelSteps);
  const scale = (Math.min(rw, rh) * 0.36 * zoom) / mesh.radius;
  const transformed = mesh.vertices.map((v) => rotatePoint3d(v, mesh.center, yaw, pitch));
  const { facesProcessed, fallbackReason } = rasterizeAllFaces(
    mesh,
    transformed,
    target,
    scale,
    maxFrameMs,
    startMs,
  );
  if (fallbackReason) {
    renderSimplifiedFallback(ctx, mesh, w, h, yaw, pitch, zoom, fallbackReason);
    return {
      rasterWidth: rw,
      rasterHeight: rh,
      resolutionCapped,
      facesProcessed,
      pixelSteps: target.stepsUsed,
      elapsedMs: nowMs() - startMs,
      simplified: true,
      fallbackReason,
    };
  }

  flushRasterPixels(ctx, target.pixels, rw, rh, w, h);
  return {
    rasterWidth: rw,
    rasterHeight: rh,
    resolutionCapped,
    facesProcessed,
    pixelSteps: target.stepsUsed,
    elapsedMs: nowMs() - startMs,
    simplified: false,
  };
}
