import { VellumError } from "../errors.js";
import type { TiffPageDescriptor } from "./tiff-adapter.js";
import { decodeCcittGroup3, decodeCcittGroup4, reverseBitOrderBytes } from "./tiff-ccitt.js";
import { decodePackBits, decodeTiffSamplesToRgba } from "./tiff-decoder.js";
import { inflateTiffDeflate } from "./tiff-deflate.js";
import { applyHorizontalPredictor, decodeTiffLzw } from "./tiff-lzw.js";

export function isSupportedTiffCompression(compression: number): boolean {
  return (
    compression === 1 ||
    compression === 2 ||
    compression === 3 ||
    compression === 4 ||
    compression === 5 ||
    compression === 8 ||
    compression === 32773 ||
    compression === 32946
  );
}

function decodeSyncChunk(
  chunk: Uint8Array,
  compression: number,
  width: number,
  height: number,
  expectedBytes: number,
  fillOrder = 1,
  t4Options = 0,
): Uint8Array {
  if (compression === 1) return chunk;
  if (compression === 32773) return decodePackBits(chunk, expectedBytes);
  if (compression === 5) return decodeTiffLzw(chunk, expectedBytes);
  const faxSrc = fillOrder === 2 ? reverseBitOrderBytes(chunk) : chunk;
  if (compression === 2) return decodeCcittGroup3(faxSrc, width, height, false, false);
  if (compression === 3)
    return decodeCcittGroup3(faxSrc, width, height, true, (t4Options & 1) !== 0);
  if (compression === 4) return decodeCcittGroup4(faxSrc, width, height);
  throw new VellumError(
    "UNSUPPORTED_FORMAT",
    `Compression ${compression} requires async decoding (use parseTiffIfdsAsync).`,
  );
}

async function decodeChunkAsync(
  chunk: Uint8Array,
  compression: number,
  width: number,
  height: number,
  expectedBytes: number,
  fillOrder = 1,
  t4Options = 0,
): Promise<Uint8Array> {
  if (compression === 8 || compression === 32946) {
    return inflateTiffDeflate(chunk, expectedBytes);
  }
  return decodeSyncChunk(chunk, compression, width, height, expectedBytes, fillOrder, t4Options);
}

function sliceChunks(bytes: Uint8Array, offsets: readonly number[], counts: readonly number[]) {
  return offsets.map((off, i) => {
    const len = counts[i] ?? Math.max(0, bytes.length - off);
    if (off < 0 || off + len > bytes.length) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF chunk data exceeds file length.");
    }
    return bytes.subarray(off, off + len);
  });
}

function blitTileRgba(
  pageRgba: Uint8ClampedArray,
  pageW: number,
  pageH: number,
  tileRgba: Uint8ClampedArray,
  tileW: number,
  tileH: number,
  originX: number,
  originY: number,
): void {
  const copyW = Math.min(tileW, pageW - originX);
  const copyH = Math.min(tileH, pageH - originY);
  for (let ty = 0; ty < copyH; ty++) {
    const srcStart = ty * tileW * 4;
    const dstStart = ((originY + ty) * pageW + originX) * 4;
    pageRgba.set(tileRgba.subarray(srcStart, srcStart + copyW * 4), dstStart);
  }
}

function finalizeDecodedRaw(
  raw: Uint8Array,
  desc: TiffPageDescriptor,
  width: number,
  height: number,
): Uint8ClampedArray {
  if (desc.predictor === 2 && (desc.bitsPerSample === 8 || desc.bitsPerSample === 16)) {
    applyHorizontalPredictor(
      raw,
      width,
      height,
      desc.samplesPerPixel,
      desc.bitsPerSample,
      desc.littleEndian,
    );
  }
  return decodeTiffSamplesToRgba(raw, {
    width,
    height,
    bitsPerSample: desc.bitsPerSample,
    samplesPerPixel: desc.samplesPerPixel,
    photometric: desc.photometric,
    planarConfiguration: desc.planarConfiguration,
    littleEndian: desc.littleEndian,
    ...(desc.colorMap ? { colorMap: desc.colorMap } : {}),
  });
}

function expectedBytesFor(desc: TiffPageDescriptor, width: number, height: number): number {
  return desc.bitsPerSample === 1
    ? Math.ceil(width / 8) * height
    : width * height * desc.samplesPerPixel * Math.max(1, Math.ceil(desc.bitsPerSample / 8));
}

function mergeDecodedStrips(
  chunks: readonly Uint8Array[],
  desc: TiffPageDescriptor,
  decodeFn: (c: Uint8Array, h: number, exp: number) => Uint8Array,
): Uint8Array {
  const rowsPerStrip = desc.rowsPerStrip ?? desc.height;
  const isPlanar = desc.planarConfiguration === 2 && desc.samplesPerPixel > 1;
  const stripsPerPlane = Math.max(1, Math.ceil(desc.height / rowsPerStrip));
  const merged = new Uint8Array(desc.expectedBytes);
  let cursor = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!chunk) continue;
    const remaining = desc.expectedBytes - cursor;
    if (remaining <= 0) break;
    const rowIdx = isPlanar ? i % stripsPerPlane : i;
    const stripH = Math.min(rowsPerStrip, Math.max(1, desc.height - rowIdx * rowsPerStrip));
    const fullExp = expectedBytesFor(desc, desc.width, stripH);
    const stripExp = isPlanar ? Math.ceil(fullExp / desc.samplesPerPixel) : fullExp;
    const decoded = decodeFn(chunk, stripH, Math.min(remaining, stripExp));
    const copyLen = Math.min(decoded.byteLength, remaining);
    merged.set(decoded.subarray(0, copyLen), cursor);
    cursor += copyLen;
  }
  if (cursor < desc.expectedBytes) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF pixel data is truncated (${cursor} < ${desc.expectedBytes} bytes).`,
    );
  }
  return merged;
}

export function decodeTiffRgbaSync(bytes: Uint8Array, desc: TiffPageDescriptor): Uint8ClampedArray {
  const chunks = sliceChunks(bytes, desc.offsets, desc.counts);
  if (desc.tileWidth && desc.tileLength) {
    const tw = desc.tileWidth;
    const th = desc.tileLength;
    const tilesAcross = Math.ceil(desc.width / tw);
    const tileExp = expectedBytesFor(desc, tw, th);
    const pageRgba = new Uint8ClampedArray(desc.width * desc.height * 4);
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (!chunk) continue;
      const raw = decodeSyncChunk(
        chunk,
        desc.compression,
        tw,
        th,
        tileExp,
        desc.fillOrder,
        desc.t4Options,
      );
      const tileRgba = finalizeDecodedRaw(raw, desc, tw, th);
      blitTileRgba(
        pageRgba,
        desc.width,
        desc.height,
        tileRgba,
        tw,
        th,
        (i % tilesAcross) * tw,
        Math.floor(i / tilesAcross) * th,
      );
    }
    return pageRgba;
  }
  const merged = mergeDecodedStrips(chunks, desc, (c, h, exp) =>
    decodeSyncChunk(c, desc.compression, desc.width, h, exp, desc.fillOrder, desc.t4Options),
  );
  return finalizeDecodedRaw(merged, desc, desc.width, desc.height);
}

async function decodeDeflateTiles(
  chunks: readonly Uint8Array[],
  desc: TiffPageDescriptor,
  tw: number,
  th: number,
): Promise<Uint8ClampedArray> {
  const tilesAcross = Math.ceil(desc.width / tw);
  const tileExp = expectedBytesFor(desc, tw, th);
  const pageRgba = new Uint8ClampedArray(desc.width * desc.height * 4);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!chunk) continue;
    const raw = await decodeChunkAsync(chunk, desc.compression, tw, th, tileExp);
    const tileRgba = finalizeDecodedRaw(raw, desc, tw, th);
    blitTileRgba(
      pageRgba,
      desc.width,
      desc.height,
      tileRgba,
      tw,
      th,
      (i % tilesAcross) * tw,
      Math.floor(i / tilesAcross) * th,
    );
  }
  return pageRgba;
}

async function decodeDeflateStrips(
  chunks: readonly Uint8Array[],
  desc: TiffPageDescriptor,
): Promise<Uint8ClampedArray> {
  const rowsPerStrip = desc.rowsPerStrip ?? desc.height;
  const isPlanar = desc.planarConfiguration === 2 && desc.samplesPerPixel > 1;
  const stripsPerPlane = Math.max(1, Math.ceil(desc.height / rowsPerStrip));
  const merged = new Uint8Array(desc.expectedBytes);
  let cursor = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!chunk) continue;
    const remaining = desc.expectedBytes - cursor;
    if (remaining <= 0) break;
    const rowIdx = isPlanar ? i % stripsPerPlane : i;
    const stripH = Math.min(rowsPerStrip, Math.max(1, desc.height - rowIdx * rowsPerStrip));
    const fullExp = expectedBytesFor(desc, desc.width, stripH);
    const stripExp = isPlanar ? Math.ceil(fullExp / desc.samplesPerPixel) : fullExp;
    const decoded = await decodeChunkAsync(
      chunk,
      desc.compression,
      desc.width,
      stripH,
      Math.min(remaining, stripExp),
    );
    const copyLen = Math.min(decoded.byteLength, remaining);
    merged.set(decoded.subarray(0, copyLen), cursor);
    cursor += copyLen;
  }
  if (cursor < desc.expectedBytes) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF pixel data is truncated (${cursor} < ${desc.expectedBytes} bytes).`,
    );
  }
  return finalizeDecodedRaw(merged, desc, desc.width, desc.height);
}

export async function decodeTiffRgbaAsync(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
): Promise<Uint8ClampedArray> {
  if (desc.compression !== 8 && desc.compression !== 32946) {
    return decodeTiffRgbaSync(bytes, desc);
  }
  const chunks = sliceChunks(bytes, desc.offsets, desc.counts);
  if (desc.tileWidth && desc.tileLength) {
    return decodeDeflateTiles(chunks, desc, desc.tileWidth, desc.tileLength);
  }
  return decodeDeflateStrips(chunks, desc);
}
