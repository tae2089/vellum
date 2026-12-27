import { concatBytes } from "./pdf-crypto.js";
import { zlibDeflateSync, zlibInflateAsync } from "./pdf-flate.js";
import { collectPlacedImageSizes, type ImagePlacements } from "./pdf-image-placement.js";
import { namedPdfFields, rewritePdfEntries } from "./pdf-name-entries.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { verifiedStreamSplit } from "./pdf-optimizer-gc.js";
import { parseImagePredictor, unfilterPngRows } from "./pdf-png-predictor.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfResourceReferences } from "./pdf-reference-scan.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "./worker/binary-wasm-bridge.js";
import { bilinearDownsampleWithWasm } from "./worker/compute-wasm-bridge.js";

function tryBilinearDownsampleWasm(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  channels: number,
): Uint8Array | null {
  if (src.byteLength < DEFAULT_BINARY_WASM_THRESHOLD_BYTES) return null;
  try {
    return bilinearDownsampleWithWasm(src, srcW, srcH, dstW, dstH, channels);
  } catch {
    return null;
  }
}

/** Bilinearly resamples interleaved 8-bit RGB or Grayscale image pixels. */
export function bilinearDownsample(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  channels: number,
): Uint8Array {
  const wasmOut = tryBilinearDownsampleWasm(src, srcW, srcH, dstW, dstH, channels);
  if (wasmOut !== null) return wasmOut;
  const out = new Uint8Array(dstW * dstH * channels);
  const xRatio = srcW > 1 && dstW > 1 ? (srcW - 1) / (dstW - 1) : 0;
  const yRatio = srcH > 1 && dstH > 1 ? (srcH - 1) / (dstH - 1) : 0;
  for (let dy = 0; dy < dstH; dy++) {
    const sy = dy * yRatio;
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    for (let dx = 0; dx < dstW; dx++) {
      const sx = dx * xRatio;
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;
      const dstOff = (dy * dstW + dx) * channels;
      for (let c = 0; c < channels; c++) {
        const p00 = src[(y0 * srcW + x0) * channels + c] ?? 0;
        const p10 = src[(y0 * srcW + x1) * channels + c] ?? 0;
        const p01 = src[(y1 * srcW + x0) * channels + c] ?? 0;
        const p11 = src[(y1 * srcW + x1) * channels + c] ?? 0;
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        out[dstOff + c] = Math.round(top + (bot - top) * fy);
      }
    }
  }
  return out;
}

interface ImageCandidateMeta {
  width: number;
  height: number;
  channels: number;
  isFlate: boolean;
  predictor: number;
  dictText: string;
  payload: Uint8Array;
}

function inspectImageObject(
  obj: ParsedIndirectObject,
  objects: ReadonlyMap<number, ParsedIndirectObject>,
): ImageCandidateMeta | null {
  const { bodyBytes } = obj;
  const stream = verifiedStreamSplit(obj, objects);
  if (!stream) return null;
  const dictText = decodeRawLatin1(bodyBytes.subarray(0, stream.dictEnd));
  const fields = namedPdfFields(dictText);
  if (fields.get("Subtype") !== "/Image" || fields.get("BitsPerComponent") !== "8") return null;
  if (
    fields.has("SMask") ||
    fields.has("Mask") ||
    fields.has("Decode") ||
    fields.get("ImageMask") === "true"
  )
    return null;
  const space = fields.get("ColorSpace");
  const channels = space === "/DeviceRGB" ? 3 : space === "/DeviceGray" ? 1 : 0;
  if (!channels) return null;
  const filterVal = fields.get("Filter");
  const isFlate = filterVal === "/FlateDecode";
  if (filterVal && !isFlate) return null;
  const width = Number(fields.get("Width"));
  const height = Number(fields.get("Height"));
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    return null;
  const predictor = isFlate ? parseImagePredictor(dictText) : 1;
  if (predictor === null) return null;
  return {
    width,
    height,
    channels,
    isFlate,
    predictor,
    dictText,
    payload: bodyBytes.subarray(stream.dataStart, stream.dataEnd),
  };
}

function computeTargetDims(
  meta: ImageCandidateMeta,
  placed: ImagePlacements,
  id: number,
  downsampleDpi: number,
): { dstW: number; dstH: number } | null {
  const size = placed?.get(id);
  if (placed !== undefined && !size) return null;
  const scale = size
    ? (Math.max(size.widthPt / meta.width, size.heightPt / meta.height) * downsampleDpi) / 72
    : downsampleDpi / 150;
  if (!(scale > 0 && scale < 0.95)) return null;
  const dstW = Math.min(meta.width, Math.max(8, Math.round(meta.width * scale)));
  const dstH = Math.min(meta.height, Math.max(8, Math.round(meta.height * scale)));
  if (dstW >= meta.width && dstH >= meta.height) return null;
  return { dstW, dstH };
}

function rewriteImageObject(
  meta: ImageCandidateMeta,
  dstW: number,
  dstH: number,
  compressed: Uint8Array,
): Uint8Array {
  // Replace complete top-level entries, including an indirect /Length N G R.
  // Preserve nested dictionaries and original shared length objects.
  const dict = rewritePdfEntries(
    meta.dictText,
    ({ key, depth }) => {
      if (depth !== 1) return;
      if (key === "Width") return `/Width ${dstW}`;
      if (key === "Height") return `/Height ${dstH}`;
      if (key === "Length" || key === "DecodeParms" || key === "Filter") return "";
      return undefined;
    },
    `/Filter /FlateDecode /Length ${compressed.byteLength}`,
  );
  return concatBytes([
    encodeRawLatin1(`${dict}\nstream\n`),
    compressed,
    encodeRawLatin1("\nendstream"),
  ]);
}

function collectExcludedMaskObjects(objects: readonly ParsedIndirectObject[]): Set<number> {
  const excluded = new Set<number>();
  for (const obj of objects) {
    const stream = splitObjectStream(obj.bodyBytes);
    if (!stream) continue;
    const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, stream.dictEnd));
    for (const { name, objectNumber } of pdfResourceReferences(dict)) {
      if (name === "SMask" || name === "Mask") excluded.add(objectNumber);
    }
  }
  return excluded;
}

/**
 * Synchronously downsamples uncompressed 8bpc RGB/Grayscale image XObjects exceeding `downsampleDpi`
 * and recompresses them with pure-TS zlib Flate encoding (#733).
 */
export function downsampleImageXObjects(
  objects: readonly ParsedIndirectObject[],
  downsampleDpi: number,
): { objects: ParsedIndirectObject[]; downsampledImageCount: number } {
  if (!(downsampleDpi > 0)) return { objects: [...objects], downsampledImageCount: 0 };
  const placed = collectPlacedImageSizes(objects);
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const excludedMasks = collectExcludedMaskObjects(objects);
  let count = 0;
  const out = objects.map((obj) => {
    if (excludedMasks.has(obj.objectNumber)) return obj;
    const meta = inspectImageObject(obj, byId);
    if (!meta || meta.isFlate) return obj;
    const expected = meta.width * meta.height * meta.channels;
    if (meta.payload.byteLength < expected) return obj;
    const dims = computeTargetDims(meta, placed, obj.objectNumber, downsampleDpi);
    if (!dims) return obj;
    const resized = bilinearDownsample(
      meta.payload.subarray(0, expected),
      meta.width,
      meta.height,
      dims.dstW,
      dims.dstH,
      meta.channels,
    );
    const compressed = zlibDeflateSync(resized);
    const bodyBytes = rewriteImageObject(meta, dims.dstW, dims.dstH, compressed);
    if (bodyBytes.byteLength >= obj.bodyBytes.byteLength) return obj;
    count += 1;
    return { ...obj, bodyBytes };
  });
  return { objects: out, downsampledImageCount: count };
}

/** Default cumulative decompression budget across all images during optimization (#863). */
export const DEFAULT_MAX_TOTAL_INFLATE_BYTES = 64 * 1024 * 1024;

export interface AsyncImageDownsampleResult {
  objects: ParsedIndirectObject[];
  downsampledImageCount: number;
  skippedOversizedImageCount: number;
  warnings: string[];
}

async function decodeImagePayloadCapped(
  objNum: number,
  meta: ImageCandidateMeta,
  expectedPerImage: number,
  maxImageInflateBytes: number,
  remainingBudget: number,
  maxTotalBytes: number,
  warnings: string[],
): Promise<Uint8Array | null> {
  if (!meta.isFlate) return meta.payload;
  if (expectedPerImage > maxImageInflateBytes) {
    warnings.push(
      `Skipped image object ${objNum}: image decoded size (${expectedPerImage} bytes) exceeded per-image limit (${maxImageInflateBytes} bytes).`,
    );
    return null;
  }
  if (expectedPerImage > remainingBudget) {
    warnings.push(
      `Skipped image object ${objNum}: cumulative decompression budget (${maxTotalBytes} bytes) exhausted (${remainingBudget} bytes remaining).`,
    );
    return null;
  }
  const raw = await zlibInflateAsync(meta.payload, expectedPerImage);
  if (!raw) {
    warnings.push(
      `Skipped image object ${objNum}: decompressed stream exceeded safe per-image limit (${expectedPerImage} bytes) or was corrupted.`,
    );
  }
  return raw;
}

async function tryDownsampleOneImage(
  obj: ParsedIndirectObject,
  excludedMasks: ReadonlySet<number>,
  placed: ImagePlacements,
  byId: ReadonlyMap<number, ParsedIndirectObject>,
  downsampleDpi: number,
  maxImageInflateBytes: number,
  remainingBudget: number,
  maxTotalBytes: number,
  warnings: string[],
): Promise<{
  obj: ParsedIndirectObject;
  inflated: number;
  downsampled: boolean;
  skipped: boolean;
}> {
  const meta = excludedMasks.has(obj.objectNumber) ? null : inspectImageObject(obj, byId);
  if (!meta) return { obj, inflated: 0, downsampled: false, skipped: false };
  const expected = meta.width * meta.height * meta.channels;
  const raw = await decodeImagePayloadCapped(
    obj.objectNumber,
    meta,
    expected + meta.height,
    maxImageInflateBytes,
    remainingBudget,
    maxTotalBytes,
    warnings,
  );
  if (!raw) return { obj, inflated: 0, downsampled: false, skipped: true };
  const inflated = meta.isFlate ? raw.byteLength : 0;
  const pixels =
    meta.predictor >= 10 && meta.predictor <= 15
      ? unfilterPngRows(raw, meta.width, meta.height, meta.channels)
      : raw;
  const dims =
    pixels && pixels.byteLength >= expected
      ? computeTargetDims(meta, placed, obj.objectNumber, downsampleDpi)
      : null;
  if (!pixels || !dims) return { obj, inflated, downsampled: false, skipped: false };
  const resized = bilinearDownsample(
    pixels.subarray(0, expected),
    meta.width,
    meta.height,
    dims.dstW,
    dims.dstH,
    meta.channels,
  );
  const bodyBytes = rewriteImageObject(meta, dims.dstW, dims.dstH, zlibDeflateSync(resized));
  if (bodyBytes.byteLength < obj.bodyBytes.byteLength) {
    return { obj: { ...obj, bodyBytes }, inflated, downsampled: true, skipped: false };
  }
  return { obj, inflated, downsampled: false, skipped: false };
}

/** Default per-image decompression cap during optimization (#958). */
export const DEFAULT_MAX_IMAGE_INFLATE_BYTES = 128 * 1024 * 1024;

/** Default ceiling for automatic proportional cumulative decompression budget (#958). */
export const DEFAULT_MAX_PROPORTIONAL_INFLATE_BYTES = 512 * 1024 * 1024;

/** Async variant that decodes and downsamples `/FlateDecode` images with per-image and cumulative caps (#863, #958). */
export async function downsampleImageXObjectsAsync(
  objects: readonly ParsedIndirectObject[],
  downsampleDpi: number,
  maxTotalBytes = DEFAULT_MAX_TOTAL_INFLATE_BYTES,
  maxImageBytes = DEFAULT_MAX_IMAGE_INFLATE_BYTES,
): Promise<AsyncImageDownsampleResult> {
  if (!(downsampleDpi > 0)) {
    return {
      objects: [...objects],
      downsampledImageCount: 0,
      skippedOversizedImageCount: 0,
      warnings: [],
    };
  }
  const placed = collectPlacedImageSizes(objects);
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const excludedMasks = collectExcludedMaskObjects(objects);
  let count = 0;
  let skippedOversizedImageCount = 0;
  let totalInflated = 0;
  const warnings: string[] = [];
  const out: ParsedIndirectObject[] = [];
  for (const obj of objects) {
    const res = await tryDownsampleOneImage(
      obj,
      excludedMasks,
      placed,
      byId,
      downsampleDpi,
      maxImageBytes,
      Math.max(0, maxTotalBytes - totalInflated),
      maxTotalBytes,
      warnings,
    );
    totalInflated += res.inflated;
    if (res.downsampled) count += 1;
    if (res.skipped) skippedOversizedImageCount += 1;
    out.push(res.obj);
  }
  return { objects: out, downsampledImageCount: count, skippedOversizedImageCount, warnings };
}
