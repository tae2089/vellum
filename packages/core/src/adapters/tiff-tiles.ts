import { VellumError } from "../errors.js";
import type { TiffPageDescriptor } from "./tiff-adapter.js";
import { assertTiffDescriptorBounds, computeTiffExpectedBytes } from "./tiff-bounds.js";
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
  // Apply FillOrder 2 (LSB-to-MSB) bit reversal to all compressions, not just CCITT fax (#1143).
  const src = fillOrder === 2 ? reverseBitOrderBytes(chunk) : chunk;
  if (compression === 1) return src;
  if (compression === 32773) return decodePackBits(src, expectedBytes);
  if (compression === 5) return decodeTiffLzw(src, expectedBytes);
  if (compression === 2) return decodeCcittGroup3(src, width, height, false, false);
  if (compression === 3) return decodeCcittGroup3(src, width, height, true, (t4Options & 1) !== 0);
  if (compression === 4) return decodeCcittGroup4(src, width, height);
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
    const src = fillOrder === 2 ? reverseBitOrderBytes(chunk) : chunk;
    return inflateTiffDeflate(src, expectedBytes);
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
    if (desc.planarConfiguration === 2 && desc.samplesPerPixel > 1) {
      // Restore horizontal differencing per plane with 1 sample per pixel (#1142).
      const planeLen = Math.floor(raw.byteLength / desc.samplesPerPixel);
      for (let p = 0; p < desc.samplesPerPixel; p++) {
        applyHorizontalPredictor(
          raw.subarray(p * planeLen, (p + 1) * planeLen),
          width,
          height,
          1,
          desc.bitsPerSample,
          desc.littleEndian,
        );
      }
    } else {
      applyHorizontalPredictor(
        raw,
        width,
        height,
        desc.samplesPerPixel,
        desc.bitsPerSample,
        desc.littleEndian,
      );
    }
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
    ...(desc.extraSamples ? { extraSamples: desc.extraSamples } : {}),
  });
}

function expectedBytesFor(desc: TiffPageDescriptor, width: number, height: number): number {
  return computeTiffExpectedBytes(width, height, desc.samplesPerPixel, desc.bitsPerSample);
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
    const stripExp = isPlanar
      ? computeTiffExpectedBytes(desc.width, stripH, 1, desc.bitsPerSample)
      : fullExp;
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

function assemblePlanarTile(
  planeChunks: readonly Uint8Array[],
  planeExp: number,
  samplesPerPixel: number,
): Uint8Array {
  const merged = new Uint8Array(planeExp * samplesPerPixel);
  for (let p = 0; p < samplesPerPixel; p++) {
    const src = planeChunks[p];
    if (src) merged.set(src.subarray(0, planeExp), p * planeExp);
  }
  return merged;
}

function decodeSingleTileSync(
  chunks: readonly Uint8Array[],
  desc: TiffPageDescriptor,
  tileIndex: number,
  tilesPerPlane: number,
  tw: number,
  th: number,
  tileExp: number,
  planeExp: number,
): Uint8Array | null {
  if (desc.planarConfiguration === 2 && desc.samplesPerPixel > 1) {
    const planes: Uint8Array[] = [];
    for (let p = 0; p < desc.samplesPerPixel; p++) {
      const ch = chunks[p * tilesPerPlane + tileIndex];
      if (!ch) continue;
      planes.push(
        decodeSyncChunk(ch, desc.compression, tw, th, planeExp, desc.fillOrder, desc.t4Options),
      );
    }
    return assemblePlanarTile(planes, planeExp, desc.samplesPerPixel);
  }
  const chunk = chunks[tileIndex];
  return chunk
    ? decodeSyncChunk(chunk, desc.compression, tw, th, tileExp, desc.fillOrder, desc.t4Options)
    : null;
}

export function decodeTiffRgbaSync(bytes: Uint8Array, desc: TiffPageDescriptor): Uint8ClampedArray {
  if (desc.unsupportedReason) {
    throw new VellumError("UNSUPPORTED_FORMAT", desc.unsupportedReason);
  }
  assertTiffDescriptorBounds(desc);
  const chunks = sliceChunks(bytes, desc.offsets, desc.counts);
  if (desc.tileWidth && desc.tileLength) {
    const tw = desc.tileWidth;
    const th = desc.tileLength;
    const tilesAcross = Math.ceil(desc.width / tw);
    const tilesPerPlane = tilesAcross * Math.ceil(desc.height / th);
    const tileExp = expectedBytesFor(desc, tw, th);
    const planeExp = computeTiffExpectedBytes(tw, th, 1, desc.bitsPerSample);
    const pageRgba = new Uint8ClampedArray(desc.width * desc.height * 4);
    for (let t = 0; t < tilesPerPlane; t++) {
      const raw = decodeSingleTileSync(chunks, desc, t, tilesPerPlane, tw, th, tileExp, planeExp);
      if (!raw) continue;
      const tileRgba = finalizeDecodedRaw(raw, desc, tw, th);
      blitTileRgba(
        pageRgba,
        desc.width,
        desc.height,
        tileRgba,
        tw,
        th,
        (t % tilesAcross) * tw,
        Math.floor(t / tilesAcross) * th,
      );
    }
    return pageRgba;
  }
  const merged = mergeDecodedStrips(chunks, desc, (c, h, exp) =>
    decodeSyncChunk(c, desc.compression, desc.width, h, exp, desc.fillOrder, desc.t4Options),
  );
  return finalizeDecodedRaw(merged, desc, desc.width, desc.height);
}

async function decodeSingleTileAsync(
  chunks: readonly Uint8Array[],
  desc: TiffPageDescriptor,
  tileIndex: number,
  tilesPerPlane: number,
  tw: number,
  th: number,
  tileExp: number,
  planeExp: number,
): Promise<Uint8Array | null> {
  if (desc.planarConfiguration === 2 && desc.samplesPerPixel > 1) {
    const planes: Uint8Array[] = [];
    for (let p = 0; p < desc.samplesPerPixel; p++) {
      const ch = chunks[p * tilesPerPlane + tileIndex];
      if (!ch) continue;
      planes.push(
        await decodeChunkAsync(
          ch,
          desc.compression,
          tw,
          th,
          planeExp,
          desc.fillOrder,
          desc.t4Options,
        ),
      );
    }
    return assemblePlanarTile(planes, planeExp, desc.samplesPerPixel);
  }
  const chunk = chunks[tileIndex];
  return chunk
    ? decodeChunkAsync(chunk, desc.compression, tw, th, tileExp, desc.fillOrder, desc.t4Options)
    : null;
}

async function decodeDeflateTiles(
  chunks: readonly Uint8Array[],
  desc: TiffPageDescriptor,
  tw: number,
  th: number,
): Promise<Uint8ClampedArray> {
  const tilesAcross = Math.ceil(desc.width / tw);
  const tilesPerPlane = tilesAcross * Math.ceil(desc.height / th);
  const tileExp = expectedBytesFor(desc, tw, th);
  const planeExp = computeTiffExpectedBytes(tw, th, 1, desc.bitsPerSample);
  const pageRgba = new Uint8ClampedArray(desc.width * desc.height * 4);
  for (let t = 0; t < tilesPerPlane; t++) {
    const raw = await decodeSingleTileAsync(
      chunks,
      desc,
      t,
      tilesPerPlane,
      tw,
      th,
      tileExp,
      planeExp,
    );
    if (!raw) continue;
    const tileRgba = finalizeDecodedRaw(raw, desc, tw, th);
    blitTileRgba(
      pageRgba,
      desc.width,
      desc.height,
      tileRgba,
      tw,
      th,
      (t % tilesAcross) * tw,
      Math.floor(t / tilesAcross) * th,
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
    const stripExp = isPlanar
      ? computeTiffExpectedBytes(desc.width, stripH, 1, desc.bitsPerSample)
      : fullExp;
    const decoded = await decodeChunkAsync(
      chunk,
      desc.compression,
      desc.width,
      stripH,
      Math.min(remaining, stripExp),
      desc.fillOrder,
      desc.t4Options,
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
  assertTiffDescriptorBounds(desc);
  const chunks = sliceChunks(bytes, desc.offsets, desc.counts);
  if (desc.tileWidth && desc.tileLength) {
    return decodeDeflateTiles(chunks, desc, desc.tileWidth, desc.tileLength);
  }
  return decodeDeflateStrips(chunks, desc);
}
