import { VellumError } from "../errors.js";
import { assertTiffPhotometricSamples } from "./tiff-bounds.js";

/** Decodes a PackBits byte stream, returning the exact decoded slice (not zero-padded). (#476) */
export function decodePackBits(src: Uint8Array, maxLen: number): Uint8Array {
  const out = new Uint8Array(maxLen);
  let si = 0;
  let di = 0;
  while (si < src.length && di < maxLen) {
    const rawByte = src[si] ?? 0;
    const header = rawByte > 127 ? rawByte - 256 : rawByte;
    si += 1;
    if (header >= 0) {
      const needed = header + 1;
      if (si + needed > src.length) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF PackBits stream is truncated.");
      }
      const count = Math.min(needed, maxLen - di);
      out.set(src.subarray(si, si + count), di);
      si += count;
      di += count;
    } else if (header !== -128) {
      if (si >= src.length) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF PackBits stream is truncated.");
      }
      const repeat = Math.min(1 - header, maxLen - di);
      const val = src[si] ?? 0;
      si += 1;
      out.fill(val, di, di + repeat);
      di += repeat;
    }
  }
  return out.subarray(0, di);
}

/** Merges raw or PackBits-compressed strips, failing on truncated pixel data. (#476) */
export function mergeStripChunks(
  stripChunks: readonly Uint8Array[],
  compression: number,
  expectedBytes: number,
): Uint8Array {
  const merged = new Uint8Array(expectedBytes);
  let cursor = 0;
  for (const chunk of stripChunks) {
    const remaining = expectedBytes - cursor;
    if (remaining <= 0) break;
    const decoded = compression === 32773 ? decodePackBits(chunk, remaining) : chunk;
    const copyLen = Math.min(decoded.byteLength, remaining);
    merged.set(decoded.subarray(0, copyLen), cursor);
    cursor += copyLen;
  }
  if (cursor < expectedBytes) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF pixel data is truncated (${cursor} < ${expectedBytes} bytes).`,
    );
  }
  return merged;
}

export interface TiffDecodeOptions {
  width: number;
  height: number;
  bitsPerSample: number;
  samplesPerPixel: number;
  photometric: number;
  planarConfiguration: number;
  littleEndian: boolean;
  colorMap?: readonly number[];
  extraSamples?: readonly number[];
}

export function validateTiffFormat(
  bpsValues: readonly number[],
  photometric: number,
  planarConfiguration: number,
  samplesPerPixel: number,
): number {
  if (planarConfiguration !== 1 && planarConfiguration !== 2) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported TIFF PlanarConfiguration: ${planarConfiguration}.`,
    );
  }
  const bitsPerSample = bpsValues[0] ?? 8;
  const allEqual = bpsValues.length === 0 || bpsValues.every((b) => b === bitsPerSample);
  if (!allEqual || (bitsPerSample !== 1 && bitsPerSample !== 8 && bitsPerSample !== 16)) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported TIFF BitsPerSample: [${bpsValues.join(", ")}].`,
    );
  }
  if (
    photometric !== 0 &&
    photometric !== 1 &&
    photometric !== 2 &&
    photometric !== 3 &&
    photometric !== 5
  ) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported TIFF PhotometricInterpretation: ${photometric}.`,
    );
  }
  assertTiffPhotometricSamples(photometric, samplesPerPixel, bitsPerSample);
  return bitsPerSample;
}

function readSampleRaw(
  raw: Uint8Array,
  view: DataView,
  index: number,
  bitsPerSample: number,
  littleEndian: boolean,
): number {
  if (bitsPerSample === 16) {
    const off = index * 2;
    return off + 1 < raw.byteLength ? view.getUint16(off, littleEndian) : 0;
  }
  return raw[index] ?? 0;
}

function sampleIndex(
  pixel: number,
  channel: number,
  pixelCount: number,
  spp: number,
  planarConfig: number,
): number {
  return planarConfig === 2 ? channel * pixelCount + pixel : pixel * spp + channel;
}

function unpackBilevelToRgba(
  raw: Uint8Array,
  width: number,
  height: number,
  photometric: number,
): Uint8ClampedArray {
  const rowBytes = Math.ceil(width / 8);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const byte = raw[rowOff + (x >> 3)] ?? 0;
      const bit = (byte >> (7 - (x & 7))) & 1;
      const gray = photometric === 0 ? (bit ? 0 : 255) : bit ? 255 : 0;
      const dst = (y * width + x) * 4;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = 255;
    }
  }
  return rgba;
}

function scaleToByte(val: number, bitsPerSample: number): number {
  return bitsPerSample === 16 ? val >> 8 : val;
}

function decodePaletteRgba(
  raw: Uint8Array,
  view: DataView,
  opts: TiffDecodeOptions,
): Uint8ClampedArray {
  const colorMap = opts.colorMap;
  if (!colorMap || colorMap.length < 3) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Palette TIFF is missing ColorMap tag.");
  }
  const paletteSize = Math.floor(colorMap.length / 3);
  const pixelCount = opts.width * opts.height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const idx = readSampleRaw(raw, view, i, opts.bitsPerSample, opts.littleEndian);
    const dst = i * 4;
    if (idx >= paletteSize) {
      rgba[dst + 3] = 255;
      continue;
    }
    rgba[dst] = (colorMap[idx] ?? 0) >> 8;
    rgba[dst + 1] = (colorMap[paletteSize + idx] ?? 0) >> 8;
    rgba[dst + 2] = (colorMap[paletteSize * 2 + idx] ?? 0) >> 8;
    rgba[dst + 3] = 255;
  }
  return rgba;
}

function decodeCmykRgba(
  raw: Uint8Array,
  view: DataView,
  opts: TiffDecodeOptions,
): Uint8ClampedArray {
  const pixelCount = opts.width * opts.height;
  const denom = opts.bitsPerSample === 16 ? 65535 : 255;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const get = (p: number, c: number) =>
    readSampleRaw(
      raw,
      view,
      sampleIndex(p, c, pixelCount, opts.samplesPerPixel, opts.planarConfiguration),
      opts.bitsPerSample,
      opts.littleEndian,
    ) / denom;
  for (let i = 0; i < pixelCount; i++) {
    const c = get(i, 0);
    const m = get(i, 1);
    const y = get(i, 2);
    const k = get(i, 3);
    const dst = i * 4;
    rgba[dst] = Math.round(255 * (1 - c) * (1 - k));
    rgba[dst + 1] = Math.round(255 * (1 - m) * (1 - k));
    rgba[dst + 2] = Math.round(255 * (1 - y) * (1 - k));
    rgba[dst + 3] = 255;
  }
  return rgba;
}

function unpackBilevelPaletteToRgba(
  raw: Uint8Array,
  width: number,
  height: number,
  colorMap: readonly number[],
): Uint8ClampedArray {
  const paletteSize = Math.floor(colorMap.length / 3);
  const rowBytes = Math.ceil(width / 8);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const byte = raw[rowOff + (x >> 3)] ?? 0;
      const idx = (byte >> (7 - (x & 7))) & 1;
      const dst = (y * width + x) * 4;
      if (idx < paletteSize) {
        rgba[dst] = (colorMap[idx] ?? 0) >> 8;
        rgba[dst + 1] = (colorMap[paletteSize + idx] ?? 0) >> 8;
        rgba[dst + 2] = (colorMap[paletteSize * 2 + idx] ?? 0) >> 8;
      }
      rgba[dst + 3] = 255;
    }
  }
  return rgba;
}

/** Converts associated (premultiplied) TIFF alpha to straight RGBA for Canvas 2D (#1145). */
function unpremultiplyRgba(rgba: Uint8ClampedArray): Uint8ClampedArray {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] ?? 255;
    if (a === 255) continue;
    if (a === 0) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      continue;
    }
    rgba[i] = Math.min(255, Math.round(((rgba[i] ?? 0) * 255) / a));
    rgba[i + 1] = Math.min(255, Math.round(((rgba[i + 1] ?? 0) * 255) / a));
    rgba[i + 2] = Math.min(255, Math.round(((rgba[i + 2] ?? 0) * 255) / a));
  }
  return rgba;
}

function decodeBilevel(raw: Uint8Array, opts: TiffDecodeOptions): Uint8ClampedArray {
  if (opts.photometric === 3) {
    if (!opts.colorMap || opts.colorMap.length < 3) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Palette TIFF is missing ColorMap tag.");
    }
    return unpackBilevelPaletteToRgba(raw, opts.width, opts.height, opts.colorMap);
  }
  return unpackBilevelToRgba(raw, opts.width, opts.height, opts.photometric);
}

function readSampleByte(
  raw: Uint8Array,
  view: DataView,
  opts: TiffDecodeOptions,
  pixel: number,
  channel: number,
  pixelCount: number,
): number {
  const idx = sampleIndex(
    pixel,
    channel,
    pixelCount,
    opts.samplesPerPixel,
    opts.planarConfiguration,
  );
  return scaleToByte(
    readSampleRaw(raw, view, idx, opts.bitsPerSample, opts.littleEndian),
    opts.bitsPerSample,
  );
}

function resolveAlphaChannel(opts: TiffDecodeOptions, isRgb: boolean): number {
  if (isRgb) return opts.samplesPerPixel >= 4 ? 3 : -1;
  return opts.samplesPerPixel >= 2 ? 1 : -1;
}

/** Converts decoded TIFF pixel bytes into RGBA supporting 1/8/16-bit, palette, CMYK, planar RGB, and ExtraSamples (#477, #1144, #1145, #1654). */
export function decodeTiffSamplesToRgba(
  raw: Uint8Array,
  opts: TiffDecodeOptions,
): Uint8ClampedArray {
  if (opts.bitsPerSample === 1) return decodeBilevel(raw, opts);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (opts.photometric === 3) return decodePaletteRgba(raw, view, opts);
  if (opts.photometric === 5) return decodeCmykRgba(raw, view, opts);

  const pixelCount = opts.width * opts.height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const isRgb = opts.photometric === 2 && opts.samplesPerPixel >= 3;
  const alphaChannel = resolveAlphaChannel(opts, isRgb);
  const extraSampleType = opts.extraSamples?.[0];
  // TIFF 6.0 defines alpha strictly as ExtraSamples=1 (associated) or 2 (unassociated) (#1654).
  const readAlpha = alphaChannel >= 0 && (extraSampleType === 1 || extraSampleType === 2);

  for (let i = 0; i < pixelCount; i++) {
    const dst = i * 4;
    if (isRgb) {
      rgba[dst] = readSampleByte(raw, view, opts, i, 0, pixelCount);
      rgba[dst + 1] = readSampleByte(raw, view, opts, i, 1, pixelCount);
      rgba[dst + 2] = readSampleByte(raw, view, opts, i, 2, pixelCount);
    } else {
      const v = readSampleByte(raw, view, opts, i, 0, pixelCount);
      const gray = opts.photometric === 0 ? 255 - v : v;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
    }
    rgba[dst + 3] = readAlpha ? readSampleByte(raw, view, opts, i, alphaChannel, pixelCount) : 255;
  }
  return alphaChannel >= 0 && extraSampleType === 1 ? unpremultiplyRgba(rgba) : rgba;
}
