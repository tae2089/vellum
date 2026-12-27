import {
  assertSafeRenderDimensions,
  clampRenderDimensions,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
  type RenderDimensions,
} from "../worker/render-limits.js";
import { parseRasterImageHeader } from "../worker/stamp-image-header.js";

export {
  assertSafeRenderDimensions,
  clampRenderDimensions,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
  type RenderDimensions,
};

/** Maximum supported document page dimension in points (matches ISO 32000-1 user unit cap). */
export const MAX_DOCUMENT_PAGE_SIZE_PT = 14_400;
/** Minimum supported document page dimension in points. */
export const MIN_DOCUMENT_PAGE_SIZE_PT = 1;

export interface ImageHeaderLimitOptions {
  maxSidePx?: number;
  maxPixels?: number;
}

export interface CanvasRenderSize {
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  scaleFactor: number;
  effectiveScale: number;
  clamped: boolean;
  warning?: string;
}

export interface ClampedPageSize {
  width: number;
  height: number;
  scaleFactor: number;
  clamped: boolean;
  warning?: string;
}

export type ImageHeaderCheckResult =
  | {
      ok: true;
      checked: boolean;
      width?: number;
      height?: number;
      pixels?: number;
      format?: string;
    }
  | {
      ok: false;
      oversized: boolean;
      width?: number;
      height?: number;
      pixels?: number;
      format?: string;
      warning: string;
    };

function readU16Le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readI32Le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)
  );
}

/**
 * Computes canvas CSS size and backing pixel dimensions clamped against the shared
 * #228 render bounds (`MAX_RENDER_SIDE_PX`, `MAX_RENDER_PIXELS`) while preserving aspect ratio.
 */
export function resolveCanvasRenderSize(
  pageWidth: number,
  pageHeight: number,
  scale: number,
  dpr: number,
  rotation = 0,
  formatLabel = "document",
): CanvasRenderSize {
  const safePageW = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 1;
  const safePageH = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 1;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const swapped = rotation === 90 || rotation === 270;

  const cssWidth = Math.max(1, Math.round((swapped ? safePageH : safePageW) * safeScale));
  const cssHeight = Math.max(1, Math.round((swapped ? safePageW : safePageH) * safeScale));
  const rawW = Math.max(1, Math.round(cssWidth * safeDpr));
  const rawH = Math.max(1, Math.round(cssHeight * safeDpr));
  const clamped = clampRenderDimensions(rawW, rawH);
  const wasClamped = clamped.scaleFactor < 1;

  return {
    cssWidth,
    cssHeight,
    pixelWidth: clamped.width,
    pixelHeight: clamped.height,
    scaleFactor: clamped.scaleFactor,
    effectiveScale: safeScale * safeDpr * clamped.scaleFactor,
    clamped: wasClamped,
    ...(wasClamped
      ? {
          warning: `Canvas render dimensions for ${formatLabel} were clamped from ${rawW}x${rawH} to ${clamped.width}x${clamped.height} (max ${MAX_RENDER_SIDE_PX}px side, ${MAX_RENDER_PIXELS} pixels).`,
        }
      : {}),
  };
}

/** Applies a resolved canvas render size to a canvas element's CSS and backing pixel dimensions. */
export function applyCanvasRenderSize(
  canvas: HTMLCanvasElement,
  size: CanvasRenderSize,
): CanvasRenderSize {
  canvas.style.width = `${size.cssWidth}px`;
  canvas.style.height = `${size.cssHeight}px`;
  canvas.width = size.pixelWidth;
  canvas.height = size.pixelHeight;
  return size;
}

/**
 * Normalizes declared document page dimensions to `[MIN_DOCUMENT_PAGE_SIZE_PT, MAX_DOCUMENT_PAGE_SIZE_PT]`
 * proportionally so oversized documents preserve aspect ratio and surface an explicit warning.
 */
export function clampDocumentPageSize(
  width: number,
  height: number,
  formatLabel = "document",
  maxSidePt = MAX_DOCUMENT_PAGE_SIZE_PT,
): ClampedPageSize {
  const validW = Number.isFinite(width) && width > 0;
  const validH = Number.isFinite(height) && height > 0;
  if (!validW || !validH) {
    const safeW = validW ? Math.max(MIN_DOCUMENT_PAGE_SIZE_PT, width) : 595;
    const safeH = validH ? Math.max(MIN_DOCUMENT_PAGE_SIZE_PT, height) : 842;
    const res = clampDocumentPageSize(safeW, safeH, formatLabel, maxSidePt);
    return {
      ...res,
      clamped: true,
      warning: `Declared ${formatLabel} page size (${width}x${height}pt) is invalid and was adjusted to ${res.width}x${res.height}pt.`,
    };
  }
  const baseW = Math.max(MIN_DOCUMENT_PAGE_SIZE_PT, width);
  const baseH = Math.max(MIN_DOCUMENT_PAGE_SIZE_PT, height);
  const maxDim = Math.max(baseW, baseH);
  if (maxDim <= maxSidePt && baseW === width && baseH === height) {
    return { width: baseW, height: baseH, scaleFactor: 1, clamped: false };
  }
  if (maxDim <= maxSidePt) {
    return {
      width: baseW,
      height: baseH,
      scaleFactor: 1,
      clamped: true,
      warning: `Declared ${formatLabel} page size (${width}x${height}pt) was adjusted to minimum ${baseW}x${baseH}pt.`,
    };
  }
  const factor = maxSidePt / maxDim;
  const clampedW = Math.max(MIN_DOCUMENT_PAGE_SIZE_PT, Math.round(baseW * factor * 100) / 100);
  const clampedH = Math.max(MIN_DOCUMENT_PAGE_SIZE_PT, Math.round(baseH * factor * 100) / 100);
  return {
    width: clampedW,
    height: clampedH,
    scaleFactor: factor,
    clamped: true,
    warning: `Declared ${formatLabel} page size (${width}x${height}pt) exceeds max ${maxSidePt}pt and was scaled to ${clampedW}x${clampedH}pt.`,
  };
}

/** Clamps an array of pages with declared width/height, collecting deduplicated warnings. */
export function clampDocumentPages<T extends { width: number; height: number }>(
  pages: readonly T[],
  formatLabel: string,
  maxSidePt = MAX_DOCUMENT_PAGE_SIZE_PT,
): { pages: T[]; warnings: string[] } {
  const warnings = new Set<string>();
  const normalized = pages.map((page) => {
    const clamped = clampDocumentPageSize(page.width, page.height, formatLabel, maxSidePt);
    if (clamped.warning) warnings.add(clamped.warning);
    return clamped.clamped ? { ...page, width: clamped.width, height: clamped.height } : page;
  });
  return { pages: normalized, warnings: [...warnings] };
}

function readGifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  const isGif =
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61;
  if (!isGif) return null;
  return { width: readU16Le(bytes, 6), height: readU16Le(bytes, 8) };
}

function readBmpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  const dibSize = readI32Le(bytes, 14);
  if (dibSize < 40) return null;
  return { width: readI32Le(bytes, 18), height: Math.abs(readI32Le(bytes, 22)) };
}

function parseSvgNumericAttr(openTag: string, attrName: "width" | "height"): number | null {
  const match = new RegExp(
    `\\b${attrName}\\s*=\\s*["']\\s*([0-9]+(?:\\.[0-9]+)?)\\s*(?:px)?\\s*["']`,
    "i",
  ).exec(openTag);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1] ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : null;
}

function readSvgDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  const sampleLen = Math.min(bytes.length, 2048);
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, sampleLen));
  const start = head.indexOf("<svg");
  if (start < 0) return null;
  const end = head.indexOf(">", start);
  if (end < 0) return null;
  const openTag = head.slice(start, end + 1);
  const width = parseSvgNumericAttr(openTag, "width");
  const height = parseSvgNumericAttr(openTag, "height");
  if (width === null || height === null) return null;
  return { width, height };
}

function sniffImageHeader(
  bytes: Uint8Array,
): { format: string; width: number; height: number } | null {
  const raster = parseRasterImageHeader(bytes);
  if (raster) return { format: raster.mimeType, width: raster.width, height: raster.height };
  const gif = readGifDimensions(bytes);
  if (gif) return { format: "image/gif", width: gif.width, height: gif.height };
  const bmp = readBmpDimensions(bytes);
  if (bmp) return { format: "image/bmp", width: bmp.width, height: bmp.height };
  const svg = readSvgDimensions(bytes);
  if (svg) return { format: "image/svg+xml", width: svg.width, height: svg.height };
  return null;
}

/**
 * Inspects image header bytes BEFORE calling `createImageBitmap` so oversized images
 * (exceeding `MAX_RENDER_SIDE_PX` or `MAX_RENDER_PIXELS`) are rejected without full decoding.
 * Truncated signature-only buffers return `{ ok: true, checked: false }`.
 */
export function checkImageHeaderBeforeDecode(
  bytes: Uint8Array,
  options?: ImageHeaderLimitOptions,
): ImageHeaderCheckResult {
  const maxSidePx = options?.maxSidePx ?? MAX_RENDER_SIDE_PX;
  const maxPixels = options?.maxPixels ?? MAX_RENDER_PIXELS;
  const header = sniffImageHeader(bytes);
  if (!header) {
    return { ok: true, checked: false };
  }
  const { format, width, height } = header;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return {
      ok: false,
      oversized: false,
      width,
      height,
      format,
      warning: `Invalid ${format} image dimensions (${width}x${height}).`,
    };
  }
  const pixels = width * height;
  if (
    !Number.isSafeInteger(pixels) ||
    width > maxSidePx ||
    height > maxSidePx ||
    pixels > maxPixels
  ) {
    return {
      ok: false,
      oversized: true,
      width,
      height,
      pixels,
      format,
      warning: `Image dimensions (${width}x${height}, ${pixels} pixels) exceed safety limits (max ${maxSidePx}px side, ${maxPixels} pixels) and decoding was skipped.`,
    };
  }
  return { ok: true, checked: true, width, height, pixels, format };
}
