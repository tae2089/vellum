export interface ParsedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  idat: Uint8Array;
  palette: Uint8Array | null;
  trns: Uint8Array | null;
}

export interface DecodedPngImage {
  data: Uint8Array;
  channels: number;
  alpha?: Uint8Array;
}

const ADAM7_PASSES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function readUint16Be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of chunks) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function readChunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function isValidIhdr(parsed: {
  width: number;
  height: number;
  interlace: number;
  idatCount: number;
}): boolean {
  return (
    parsed.width > 0 &&
    parsed.height > 0 &&
    parsed.idatCount > 0 &&
    (parsed.interlace === 0 || parsed.interlace === 1)
  );
}

/** Parses PNG chunks including `IHDR`, `IDAT`, `PLTE`, and `tRNS` (#600, #1472). */
export function parsePngChunks(bytes: Uint8Array): ParsedPng | null {
  if (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
  let interlace = 0;
  const idatParts: Uint8Array[] = [];
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len = view.getUint32(offset, false);
    const type = readChunkType(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(bytes.length, dataStart + len);
    if (type === "IHDR" && dataEnd - dataStart >= 13) {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8] ?? 8;
      colorType = bytes[dataStart + 9] ?? 2;
      interlace = bytes[dataStart + 12] ?? 0;
    } else if (type === "IDAT") {
      idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "PLTE") {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IEND") break;
    offset = dataStart + len + 4;
  }
  if (!isValidIhdr({ width, height, interlace, idatCount: idatParts.length })) return null;
  return {
    width,
    height,
    bitDepth,
    colorType,
    interlace,
    idat: concatChunks(idatParts),
    palette,
    trns,
  };
}

/** Returns true when `tRNS` carries valid transparency data for gray, RGB, or palette PNGs (#1472). */
export function hasValidTrns(png: ParsedPng): boolean {
  if (!png.trns) return false;
  if (png.colorType === 0) return png.trns.byteLength >= 2;
  if (png.colorType === 2) return png.trns.byteLength >= 6;
  if (png.colorType === 3) return png.trns.byteLength >= 1;
  return false;
}

export function channelCount(colorType: number): number {
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  return 1;
}

/** Estimates decoded pixel buffer bytes before inflating IDAT (#1709). */
export function estimatePngDecodedBytes(png: ParsedPng, hasTrns: boolean): number {
  const srcChannels = channelCount(png.colorType);
  const srcBpp = Math.max(1, Math.ceil((srcChannels * png.bitDepth) / 8));
  const outChannels = (png.colorType === 3 ? 3 : srcChannels) + (hasTrns ? 1 : 0);
  const effectiveBpp = Math.max(srcBpp, outChannels);
  return png.width * png.height * effectiveBpp;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterByte(filter: number, val: number, a: number, b: number, c: number): number {
  if (filter === 1) return (val + a) & 0xff;
  if (filter === 2) return (val + b) & 0xff;
  if (filter === 3) return (val + ((a + b) >> 1)) & 0xff;
  if (filter === 4) return (val + paethPredictor(a, b, c)) & 0xff;
  return val;
}

function unfilterScanlines(
  raw: Uint8Array,
  rawOffset: number,
  stride: number,
  height: number,
  bpp: number,
): Uint8Array {
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[rawOffset + y * (stride + 1)] ?? 0;
    const rowIn = rawOffset + y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? (out[rowOut + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (out[rowOut - stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (out[rowOut - stride + x - bpp] ?? 0) : 0;
      out[rowOut + x] = unfilterByte(filter, raw[rowIn + x] ?? 0, a, b, c);
    }
  }
  return out;
}

function readNativeSample(
  scan: Uint8Array,
  rowStart: number,
  x: number,
  ch: number,
  channels: number,
  bitDepth: number,
): number {
  if (bitDepth === 16) {
    const off = rowStart + (x * channels + ch) * 2;
    return ((scan[off] ?? 0) << 8) | (scan[off + 1] ?? 0);
  }
  if (bitDepth === 8) return scan[rowStart + x * channels + ch] ?? 0;
  const bitPos = (x * channels + ch) * bitDepth;
  const byteVal = scan[rowStart + (bitPos >> 3)] ?? 0;
  const shift = 8 - bitDepth - (bitPos & 7);
  return (byteVal >> shift) & ((1 << bitDepth) - 1);
}

function readSampleByte(
  scan: Uint8Array,
  rowStart: number,
  x: number,
  ch: number,
  channels: number,
  bitDepth: number,
): number {
  if (bitDepth === 16) return scan[rowStart + (x * channels + ch) * 2] ?? 0;
  if (bitDepth === 8) return scan[rowStart + x * channels + ch] ?? 0;
  const rawVal = readNativeSample(scan, rowStart, x, ch, channels, bitDepth);
  return channels === 1 ? rawVal : Math.round((rawVal * 255) / ((1 << bitDepth) - 1));
}

function computeTrnsAlpha(png: ParsedPng, scan: Uint8Array, rowStart: number, x: number): number {
  const trns = png.trns;
  if (!trns) return 255;
  if (png.colorType === 3) {
    const idx = readNativeSample(scan, rowStart, x, 0, 1, png.bitDepth);
    return idx < trns.byteLength ? (trns[idx] ?? 255) : 255;
  }
  if (png.colorType === 0 && trns.byteLength >= 2) {
    return readNativeSample(scan, rowStart, x, 0, 1, png.bitDepth) === readUint16Be(trns, 0)
      ? 0
      : 255;
  }
  if (png.colorType === 2 && trns.byteLength >= 6) {
    const r = readNativeSample(scan, rowStart, x, 0, 3, png.bitDepth);
    const g = readNativeSample(scan, rowStart, x, 1, 3, png.bitDepth);
    const b = readNativeSample(scan, rowStart, x, 2, 3, png.bitDepth);
    return r === readUint16Be(trns, 0) && g === readUint16Be(trns, 2) && b === readUint16Be(trns, 4)
      ? 0
      : 255;
  }
  return 255;
}

function writeDecodedPixel(
  dst: Uint8Array,
  dstIdx: number,
  scan: Uint8Array,
  rowStart: number,
  x: number,
  png: ParsedPng,
  channels: number,
): void {
  if (png.colorType === 3) {
    const pIdx = readSampleByte(scan, rowStart, x, 0, 1, png.bitDepth) * 3;
    const pal = png.palette;
    dst[dstIdx] = pal?.[pIdx] ?? 0;
    dst[dstIdx + 1] = pal?.[pIdx + 1] ?? 0;
    dst[dstIdx + 2] = pal?.[pIdx + 2] ?? 0;
    return;
  }
  const scaleGray = png.colorType === 0 && png.bitDepth < 8 ? 255 / ((1 << png.bitDepth) - 1) : 1;
  for (let c = 0; c < channels; c++) {
    const sample = readSampleByte(scan, rowStart, x, c, channels, png.bitDepth);
    dst[dstIdx + c] = c === 0 && scaleGray !== 1 ? Math.round(sample * scaleGray) : sample;
  }
}

function writePixelAndAlpha(
  out: Uint8Array,
  alpha: Uint8Array | undefined,
  pixelIdx: number,
  outChannels: number,
  scan: Uint8Array,
  rowStart: number,
  srcX: number,
  png: ParsedPng,
  srcChannels: number,
): void {
  writeDecodedPixel(out, pixelIdx * outChannels, scan, rowStart, srcX, png, srcChannels);
  if (alpha) alpha[pixelIdx] = computeTrnsAlpha(png, scan, rowStart, srcX);
}

function decodeLinearPng(
  png: ParsedPng,
  raw: Uint8Array,
  out: Uint8Array,
  alpha: Uint8Array | undefined,
  srcChannels: number,
  outChannels: number,
  bpp: number,
): void {
  const stride = Math.ceil((png.width * srcChannels * png.bitDepth) / 8);
  const scan = unfilterScanlines(raw, 0, stride, png.height, bpp);
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      writePixelAndAlpha(
        out,
        alpha,
        y * png.width + x,
        outChannels,
        scan,
        y * stride,
        x,
        png,
        srcChannels,
      );
    }
  }
}

function decodeAdam7Png(
  png: ParsedPng,
  raw: Uint8Array,
  out: Uint8Array,
  alpha: Uint8Array | undefined,
  srcChannels: number,
  outChannels: number,
  bpp: number,
): void {
  let rawOffset = 0;
  for (const [xStart, yStart, xStep, yStep] of ADAM7_PASSES) {
    const pw = Math.ceil((png.width - xStart) / xStep);
    const ph = Math.ceil((png.height - yStart) / yStep);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * srcChannels * png.bitDepth) / 8);
    const scan = unfilterScanlines(raw, rawOffset, stride, ph, bpp);
    rawOffset += ph * (stride + 1);
    for (let py = 0; py < ph; py++) {
      const y = yStart + py * yStep;
      for (let px = 0; px < pw; px++) {
        const x = xStart + px * xStep;
        writePixelAndAlpha(
          out,
          alpha,
          y * png.width + x,
          outChannels,
          scan,
          py * stride,
          px,
          png,
          srcChannels,
        );
      }
    }
  }
}

/** Decodes PNG scanlines (sub-byte, 16-bit, palette, Adam7, and `tRNS` alpha) to 8-bit channels. */
export function decodePngPixels8Bit(
  png: ParsedPng,
  raw: Uint8Array,
  applyTrns: boolean,
): DecodedPngImage | null {
  if (png.colorType === 3 && !png.palette) return null;
  const srcChannels = channelCount(png.colorType);
  const outChannels = png.colorType === 3 ? 3 : srcChannels;
  const bpp = Math.max(1, Math.ceil((srcChannels * png.bitDepth) / 8));
  const out = new Uint8Array(png.width * png.height * outChannels);
  const alpha = applyTrns ? new Uint8Array(png.width * png.height) : undefined;
  if (png.interlace === 0) decodeLinearPng(png, raw, out, alpha, srcChannels, outChannels, bpp);
  else decodeAdam7Png(png, raw, out, alpha, srcChannels, outChannels, bpp);
  return alpha ? { data: out, channels: outChannels, alpha } : { data: out, channels: outChannels };
}
