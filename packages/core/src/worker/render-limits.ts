import { VellumError } from "../errors.js";

export const MAX_RENDER_SIDE_PX = 8192;
export const MAX_RENDER_PIXELS = 16_777_216;
export const MAX_PDF_PAGE_COUNT = 10_000;

export interface RenderDimensions {
  width: number;
  height: number;
  scaleFactor: number;
}

/**
 * Proportionally clamps requested render pixel dimensions so neither side exceeds
 * `MAX_RENDER_SIDE_PX` nor total pixel count exceeds `MAX_RENDER_PIXELS`.
 */
export function clampRenderDimensions(width: number, height: number): RenderDimensions {
  const safeW = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));

  let factor = 1;
  const maxSide = Math.max(safeW, safeH);
  if (maxSide > MAX_RENDER_SIDE_PX) {
    factor = Math.min(factor, MAX_RENDER_SIDE_PX / maxSide);
  }
  const pixels = safeW * safeH;
  if (pixels * factor * factor > MAX_RENDER_PIXELS) {
    factor = Math.min(factor, Math.sqrt(MAX_RENDER_PIXELS / pixels));
  }

  if (factor >= 1) {
    return { width: safeW, height: safeH, scaleFactor: 1 };
  }
  return {
    width: Math.max(1, Math.floor(safeW * factor)),
    height: Math.max(1, Math.floor(safeH * factor)),
    scaleFactor: factor,
  };
}

/**
 * Validates that worker-requested render dimensions are within safe memory bounds.
 */
export function assertSafeRenderDimensions(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_RENDER_SIDE_PX ||
    height > MAX_RENDER_SIDE_PX ||
    width * height > MAX_RENDER_PIXELS
  ) {
    throw new VellumError(
      "RENDER_FAILED",
      `Render dimensions (${width}x${height}) exceed safety limits (max ${MAX_RENDER_SIDE_PX}px side, ${MAX_RENDER_PIXELS} pixels).`,
    );
  }
}
