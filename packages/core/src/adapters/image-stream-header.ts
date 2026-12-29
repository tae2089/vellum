import type { RandomAccessSource } from "../random-access-source.js";
import {
  checkImageHeaderBeforeDecode,
  type ImageHeaderCheckResult,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
} from "./canvas-limits.js";

const MAX_JPEG_MARKER_HOPS = 64;

function isSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readU16Be(buf: Uint8Array, offset: number): number {
  return ((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0);
}

async function readSofDims(
  source: RandomAccessSource,
  markerPos: number,
): Promise<{ width: number; height: number } | null> {
  const sof = await source.readSlice(markerPos + 5, 4);
  if (sof.byteLength < 4) return null;
  return { height: readU16Be(sof, 0), width: readU16Be(sof, 2) };
}

async function stepJpegMarker(
  source: RandomAccessSource,
  pos: number,
): Promise<{ nextPos: number } | { dims: { width: number; height: number } | null }> {
  const seg = await source.readSlice(pos, Math.min(16, source.size - pos));
  if (seg.byteLength < 2 || seg[0] !== 0xff) return { dims: null };
  let mIdx = 1;
  while (mIdx < seg.byteLength && seg[mIdx] === 0xff) mIdx++;
  if (mIdx >= seg.byteLength) return { dims: null };
  const marker = seg[mIdx] ?? 0;
  const markerPos = pos + mIdx - 1;
  if (marker === 0xda || marker === 0xd9) return { dims: null };
  if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) return { nextPos: markerPos + 2 };
  const lenBuf =
    mIdx + 3 <= seg.byteLength
      ? seg.subarray(mIdx + 1, mIdx + 3)
      : await source.readSlice(markerPos + 2, 2);
  if (lenBuf.byteLength < 2) return { dims: null };
  const segLen = readU16Be(lenBuf, 0);
  if (segLen < 2) return { dims: null };
  if (isSofMarker(marker)) return { dims: await readSofDims(source, markerPos) };
  return { nextPos: markerPos + 2 + segLen };
}

/**
 * Walks JPEG segment headers via tiny `readSlice` hops so oversized APP1/EXIF/ICC blocks exceeding
 * `64 KiB` never bypass pre-decode dimension checks (#3974, #3994).
 */
export async function scanStreamingJpegDimensions(
  source: RandomAccessSource,
): Promise<{ width: number; height: number } | null> {
  if (source.size < 4) return null;
  const soi = await source.readSlice(0, 2);
  if (soi[0] !== 0xff || soi[1] !== 0xd8) return null;
  let pos = 2;
  for (let hop = 0; hop < MAX_JPEG_MARKER_HOPS && pos + 4 <= source.size; hop++) {
    const step = await stepJpegMarker(source, pos);
    if ("dims" in step) return step.dims;
    pos = step.nextPos;
  }
  return null;
}

/** Validates image header dimensions on a streaming `RandomAccessSource` prior to decode. */
export async function checkStreamingImageHeader(
  source: RandomAccessSource,
  headerBytes: Uint8Array,
  mimeType: string,
): Promise<ImageHeaderCheckResult> {
  const initial = checkImageHeaderBeforeDecode(headerBytes);
  if (!initial.ok || initial.checked || mimeType !== "image/jpeg") return initial;
  const dims = await scanStreamingJpegDimensions(source);
  if (!dims) return initial;
  const { width, height } = dims;
  if (width <= 0 || height <= 0) {
    return {
      ok: false,
      oversized: false,
      width,
      height,
      format: mimeType,
      warning: `Invalid ${mimeType} image dimensions (${width}x${height}).`,
    };
  }
  const pixels = width * height;
  if (
    !Number.isSafeInteger(pixels) ||
    width > MAX_RENDER_SIDE_PX ||
    height > MAX_RENDER_SIDE_PX ||
    pixels > MAX_RENDER_PIXELS
  ) {
    return {
      ok: false,
      oversized: true,
      width,
      height,
      pixels,
      format: mimeType,
      warning: `Image dimensions (${width}x${height}, ${pixels} pixels) exceed safety limits (max ${MAX_RENDER_SIDE_PX}px side, ${MAX_RENDER_PIXELS} pixels) and decoding was skipped.`,
    };
  }
  return { ok: true, checked: true, width, height, pixels, format: mimeType };
}

/** Computes aspect-preserving target dimensions inside `MAX_RENDER_SIDE_PX` / `MAX_RENDER_PIXELS`. */
export function computeDownsampleResize(
  width: number,
  height: number,
): { resizeWidth: number; resizeHeight: number } {
  const scale = Math.min(
    1,
    MAX_RENDER_SIDE_PX / Math.max(1, width),
    MAX_RENDER_SIDE_PX / Math.max(1, height),
    Math.sqrt(MAX_RENDER_PIXELS / Math.max(1, width * height)),
  );
  return {
    resizeWidth: Math.max(1, Math.floor(width * scale)),
    resizeHeight: Math.max(1, Math.floor(height * scale)),
  };
}
