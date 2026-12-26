import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { zlibDeflateSync, zlibInflateAsync } from "./pdf-flate.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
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

function parseIntKey(dict: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+)`).exec(dict);
  if (!m?.[1]) return null;
  const v = Number.parseInt(m[1], 10);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function inspectImageObject(bodyBytes: Uint8Array): ImageCandidateMeta | null {
  const stream = splitObjectStream(bodyBytes);
  if (!stream) return null;
  const dictText = decodeRawLatin1(bodyBytes.subarray(0, stream.dictEnd));
  if (!/\/Subtype\s*\/Image\b/.test(dictText)) return null;
  if (/\/(?:SMask|Mask|Decode|ImageMask\s+true)\b/.test(dictText)) return null;
  if (parseIntKey(dictText, "BitsPerComponent") !== 8) return null;

  let channels = 0;
  if (/\/ColorSpace\s*\/DeviceRGB\b/.test(dictText)) channels = 3;
  else if (/\/ColorSpace\s*\/DeviceGray\b/.test(dictText)) channels = 1;
  else return null;

  const filterMatch = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dictText);
  const filterVal = filterMatch?.[1]?.trim() ?? "";
  const isFlate = filterVal === "/FlateDecode";
  if (filterVal && !isFlate) return null;

  const width = parseIntKey(dictText, "Width");
  const height = parseIntKey(dictText, "Height");
  if (!width || !height) return null;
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

function collectPlacedImageSizes(objects: readonly ParsedIndirectObject[]): Map<string, number> {
  const sizes = new Map<string, number>();
  const drawRe =
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+cm[\s\S]{0,60}?\/([A-Za-z0-9_.-]+)\s+Do/g;
  for (const obj of objects) {
    const stream = splitObjectStream(obj.bodyBytes);
    if (!stream) continue;
    const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, stream.dictEnd));
    if (/\/Subtype\s*\/Image\b/.test(dict)) continue;
    const text = decodeRawLatin1(obj.bodyBytes.subarray(stream.dataStart, stream.dataEnd));
    for (const m of text.matchAll(drawRe)) {
      const w = Math.hypot(Number(m[1]), Number(m[2]));
      const h = Math.hypot(Number(m[3]), Number(m[4]));
      const name = m[5] ?? "";
      const maxPt = Math.max(w, h);
      if (name && maxPt > 0) sizes.set(name, Math.max(sizes.get(name) ?? 0, maxPt));
    }
  }
  return sizes;
}

function mapXObjectNames(objects: readonly ParsedIndirectObject[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const obj of objects) {
    const dict = decodeRawLatin1(obj.bodyBytes);
    const xobjMatch = /\/XObject\s*<<([\s\S]*?)>>/.exec(dict);
    if (!xobjMatch?.[1]) continue;
    for (const { name, objectNumber } of pdfResourceReferences(xobjMatch[1])) {
      // Use the same name subset as the placement reader in collectPlacedImageSizes.
      if (/^[A-Za-z0-9_.-]+$/.test(name)) out.set(objectNumber, name);
    }
  }
  return out;
}

function computeTargetDims(
  meta: ImageCandidateMeta,
  placedPt: number | undefined,
  downsampleDpi: number,
): { dstW: number; dstH: number } | null {
  const maxSrc = Math.max(meta.width, meta.height);
  const scale = placedPt
    ? Math.min(1, ((placedPt / 72) * downsampleDpi) / maxSrc)
    : Math.min(1, downsampleDpi / 150);
  if (scale >= 0.95) return null;
  const dstW = Math.max(8, Math.round(meta.width * scale));
  const dstH = Math.max(8, Math.round(meta.height * scale));
  if (dstW >= meta.width && dstH >= meta.height) return null;
  return { dstW, dstH };
}

function rewriteImageObject(
  meta: ImageCandidateMeta,
  dstW: number,
  dstH: number,
  compressed: Uint8Array,
): Uint8Array {
  let dict = stripBalancedPdfDictEntry(meta.dictText, "/DecodeParms").text;
  dict = dict
    .replace(/\/Width\s+\d+/, `/Width ${dstW}`)
    .replace(/\/Height\s+\d+/, `/Height ${dstH}`)
    .replace(/\/Length\s+\d+/, `/Length ${compressed.byteLength}`);
  if (!/\/Filter\s*\/FlateDecode\b/.test(dict)) {
    dict = dict.replace(/>>\s*$/, " /Filter /FlateDecode >>");
  }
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
  const objNames = mapXObjectNames(objects);
  const excludedMasks = collectExcludedMaskObjects(objects);
  let count = 0;
  const out = objects.map((obj) => {
    if (excludedMasks.has(obj.objectNumber)) return obj;
    const meta = inspectImageObject(obj.bodyBytes);
    if (!meta || meta.isFlate) return obj;
    const expected = meta.width * meta.height * meta.channels;
    if (meta.payload.byteLength < expected) return obj;
    const dims = computeTargetDims(
      meta,
      placed.get(objNames.get(obj.objectNumber) ?? ""),
      downsampleDpi,
    );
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
  placed: ReadonlyMap<string, number>,
  objNames: ReadonlyMap<number, string>,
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
  const meta = excludedMasks.has(obj.objectNumber) ? null : inspectImageObject(obj.bodyBytes);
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
      ? computeTargetDims(meta, placed.get(objNames.get(obj.objectNumber) ?? ""), downsampleDpi)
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
  const objNames = mapXObjectNames(objects);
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
      objNames,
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
