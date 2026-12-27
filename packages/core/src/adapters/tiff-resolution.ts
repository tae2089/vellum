import { VellumError } from "../errors.js";
import type { TiffIfdEntry } from "./tiff-bounds.js";

/** Maximum physical aspect ratio scale factor allowed from X/YResolution tags. */
const MAX_TIFF_ASPECT_RATIO = 100;
const TAG_X_RESOLUTION = 282;
const TAG_Y_RESOLUTION = 283;
const TAG_RESOLUTION_UNIT = 296;

export interface TiffResolutionTags {
  xResolution?: number;
  yResolution?: number;
  resolutionUnit?: number;
}

/** Reads optional XResolution (282), YResolution (283), and ResolutionUnit (296) once each. */
export function readTiffResolutionTags(
  view: DataView,
  bytes: Uint8Array,
  entries: Map<number, TiffIfdEntry>,
  littleEndian: boolean,
  onValueRead: () => void,
): TiffResolutionTags {
  const result: TiffResolutionTags = {};
  const xEntry = entries.get(TAG_X_RESOLUTION);
  if (xEntry) {
    onValueRead();
    const xRes = readTiffSingleRational(view, bytes, xEntry, littleEndian);
    if (xRes !== undefined) result.xResolution = xRes;
  }
  const yEntry = entries.get(TAG_Y_RESOLUTION);
  if (yEntry) {
    onValueRead();
    const yRes = readTiffSingleRational(view, bytes, yEntry, littleEndian);
    if (yRes !== undefined) result.yResolution = yRes;
  }
  const uEntry = entries.get(TAG_RESOLUTION_UNIT);
  if (uEntry) {
    onValueRead();
    const unit = readTiffOptionalSingleInt(view, bytes, uEntry, littleEndian);
    if (unit !== undefined) result.resolutionUnit = unit;
  }
  return result;
}

function readInlineUint(
  view: DataView,
  bytes: Uint8Array,
  entry: TiffIfdEntry,
  littleEndian: boolean,
): number {
  if (entry.type === 4) {
    if (entry.valueOffset + 4 > bytes.length) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `TIFF tag ${entry.tag} entry exceeds file size.`,
      );
    }
    return view.getUint32(entry.valueOffset, littleEndian);
  }
  if (entry.type === 3) {
    if (entry.valueOffset + 2 > bytes.length) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `TIFF tag ${entry.tag} entry exceeds file size.`,
      );
    }
    return view.getUint16(entry.valueOffset, littleEndian);
  }
  if (entry.valueOffset + 1 > bytes.length) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `TIFF tag ${entry.tag} entry exceeds file size.`);
  }
  return bytes[entry.valueOffset] ?? 0;
}

/**
 * Reads a single BYTE/SHORT/LONG value without allocating an array (#1656).
 * Rejects unsupported types or count > 1 with `VellumError`.
 */
export function readTiffSingleIntStrict(
  view: DataView,
  bytes: Uint8Array,
  entry: TiffIfdEntry,
  littleEndian: boolean,
): number | undefined {
  if (entry.type !== 1 && entry.type !== 3 && entry.type !== 4) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Unsupported TIFF field type ${entry.type} for tag ${entry.tag}.`,
    );
  }
  if (entry.count > 1) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tag ${entry.tag} value count (${entry.count}) exceeds limit (1).`,
    );
  }
  if (entry.count === 0) return undefined;
  return readInlineUint(view, bytes, entry, littleEndian);
}

/**
 * Reads a single optional positive RATIONAL (type 5) or integer resolution tag
 * without allocating arrays (#1653, #1656). Returns `undefined` when missing,
 * zero, invalid, or count !== 1 so callers fall back to pixel aspect ratio.
 */
export function readTiffSingleRational(
  view: DataView,
  bytes: Uint8Array,
  entry: TiffIfdEntry,
  littleEndian: boolean,
): number | undefined {
  if (entry.count !== 1) return undefined;
  if (entry.type === 5) {
    if (entry.valueOffset + 4 > bytes.length) return undefined;
    const start = view.getUint32(entry.valueOffset, littleEndian);
    if (start > bytes.length || 8 > bytes.length - start) return undefined;
    const num = view.getUint32(start, littleEndian);
    const den = view.getUint32(start + 4, littleEndian);
    if (num === 0 || den === 0) return undefined;
    const value = num / den;
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (entry.type === 1 || entry.type === 3 || entry.type === 4) {
    const val = readInlineUint(view, bytes, entry, littleEndian);
    return val > 0 ? val : undefined;
  }
  return undefined;
}

/**
 * Reads an optional single integer tag (e.g. ResolutionUnit 296) without throwing
 * or allocating arrays (#1653, #1656).
 */
export function readTiffOptionalSingleInt(
  view: DataView,
  bytes: Uint8Array,
  entry: TiffIfdEntry,
  littleEndian: boolean,
): number | undefined {
  if (entry.count !== 1) return undefined;
  if (entry.type !== 1 && entry.type !== 3 && entry.type !== 4) return undefined;
  return readInlineUint(view, bytes, entry, littleEndian);
}

/**
 * Computes physical display dimensions honoring XResolution/YResolution aspect
 * ratio and TIFF Orientation 274 (values 5..8 swap axes) (#1653).
 */
export function resolveTiffDisplaySize(desc: {
  width: number;
  height: number;
  orientation: number;
  xResolution?: number;
  yResolution?: number;
}): { width: number; height: number } {
  let rawW = desc.width;
  let rawH = desc.height;
  const xRes = desc.xResolution;
  const yRes = desc.yResolution;
  if (
    xRes !== undefined &&
    yRes !== undefined &&
    Number.isFinite(xRes) &&
    Number.isFinite(yRes) &&
    xRes > 0 &&
    yRes > 0
  ) {
    const ratio = Math.max(xRes / yRes, yRes / xRes);
    if (ratio > 1 && ratio <= MAX_TIFF_ASPECT_RATIO) {
      const maxRes = Math.max(xRes, yRes);
      rawW = desc.width * (maxRes / xRes);
      rawH = desc.height * (maxRes / yRes);
    }
  }
  const swap = desc.orientation >= 5 && desc.orientation <= 8;
  return { width: swap ? rawH : rawW, height: swap ? rawW : rawH };
}
