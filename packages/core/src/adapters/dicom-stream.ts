import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { type DicomFrameDecoderFn, getDicomTransferSyntaxCodec } from "./dicom-compressed.js";
import { type DicomImageData, isDicomPart10Magic } from "./dicom-parse.js";
import {
  assertDicomPixelBounds,
  extractDicomFrames,
  renderDicomFrameRgba,
  validateDicomPixelFormat,
} from "./dicom-pixel.js";
import { applyDicomStreamMetadataTag } from "./dicom-stream-tags.js";
import { IMPLICIT_VR_LE } from "./dicom-tags.js";

const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);
const MAX_DICOM_FRAMES_SCAN = 20_000;

export const MAX_DICOM_STREAM_CACHE_FRAMES = 16;

export interface DicomStreamFrameRange {
  offset: number;
  length: number;
}

export interface DicomStreamIndex {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  planarConfiguration: number;
  photometricInterpretation: string;
  numberOfFrames: number;
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  transferSyntax: string;
  bigEndian: boolean;
  pixelDataOffset: number;
  encapsulated: boolean;
  frameByteLength: number;
  encapsulatedRanges?: DicomStreamFrameRange[];
  pixelSpacing?: [number, number];
  pixelAspectRatio?: [number, number];
  warnings: string[];
}

class SliceCursor {
  private buf = new Uint8Array(0);
  private bufStart = 0;
  pos = 0;

  constructor(private readonly source: RandomAccessSource) {}

  canRead(len: number): boolean {
    return this.pos + len <= this.source.size;
  }

  async read(len: number): Promise<Uint8Array> {
    if (this.pos + len > this.source.size) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Unexpected end of DICOM stream.");
    }
    if (this.pos >= this.bufStart && this.pos + len <= this.bufStart + this.buf.byteLength) {
      const start = this.pos - this.bufStart;
      this.pos += len;
      return this.buf.subarray(start, start + len);
    }
    if (len > 65_536) {
      const out = await this.source.readSlice(this.pos, len);
      this.pos += len;
      return out;
    }
    const fetchLen = Math.min(65_536, this.source.size - this.pos);
    const fetched = await this.source.readSlice(this.pos, fetchLen);
    this.buf = new Uint8Array(fetched);
    this.bufStart = this.pos;
    this.pos += len;
    return this.buf.subarray(0, len);
  }
}

async function readElementHeader(
  cur: SliceCursor,
  littleEndian: boolean,
  implicitVr: boolean,
): Promise<{ tag: number; vr: string; length: number } | null> {
  if (!cur.canRead(8)) return null;
  const head = await cur.read(8);
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const group = hv.getUint16(0, littleEndian);
  const elem = hv.getUint16(2, littleEndian);
  const tag = ((group << 16) | elem) >>> 0;
  if (implicitVr || group === 0xfffe) {
    return { tag, vr: "UN", length: hv.getUint32(4, littleEndian) };
  }
  const vr = String.fromCharCode(head[4] ?? 0, head[5] ?? 0);
  if (LONG_VRS.has(vr)) {
    const lenBuf = await cur.read(4);
    const lv = new DataView(lenBuf.buffer, lenBuf.byteOffset, lenBuf.byteLength);
    return { tag, vr, length: lv.getUint32(0, littleEndian) };
  }
  return { tag, vr, length: hv.getUint16(6, littleEndian) };
}

async function scanEncapsulatedRanges(
  source: RandomAccessSource,
  startOffset: number,
  maxFrames: number,
): Promise<DicomStreamFrameRange[]> {
  const ranges: DicomStreamFrameRange[] = [];
  let pos = startOffset;
  let first = true;
  while (pos + 8 <= source.size && ranges.length < maxFrames) {
    const item = await source.readSlice(pos, 8);
    const iv = new DataView(item.buffer, item.byteOffset, item.byteLength);
    const group = iv.getUint16(0, true);
    const elem = iv.getUint16(2, true);
    const len = iv.getUint32(4, true);
    pos += 8;
    if (group === 0xfffe && elem === 0xe0dd) break;
    if (group !== 0xfffe || elem !== 0xe000) break;
    if (!first && len > 0) ranges.push({ offset: pos, length: len });
    first = false;
    pos += len;
  }
  return ranges;
}

async function skipUndefinedSequenceStream(cur: SliceCursor, littleEndian: boolean): Promise<void> {
  let depth = 1;
  while (depth > 0 && cur.canRead(8)) {
    const head = await cur.read(8);
    const hv = new DataView(head.buffer, head.byteOffset, 8);
    const group = hv.getUint16(0, littleEndian);
    const elem = hv.getUint16(2, littleEndian);
    const len = hv.getUint32(4, littleEndian);
    if (group === 0xfffe && elem === 0xe0dd) {
      depth -= 1;
    } else if (group === 0xfffe && elem === 0xe000) {
      if (len === 0xffff_ffff) depth += 1;
      else cur.pos += len;
    } else if (group !== 0xfffe && len !== 0xffff_ffff) {
      cur.pos += len;
    }
  }
}

/**
 * Scans DICOM Part 10 metadata tags via buffered 64 KiB slices and stops at PixelData
 * `(7FE0,0010)` without reading the multi-hundred-MB pixel payload (#3973, #3988).
 */
export async function indexDicomStream(source: RandomAccessSource): Promise<DicomStreamIndex> {
  const magic = await source.readSlice(0, Math.min(132, source.size));
  if (!isDicomPart10Magic(magic)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 header.");
  }
  const idx: DicomStreamIndex = {
    rows: 1,
    columns: 1,
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    pixelRepresentation: 0,
    samplesPerPixel: 1,
    planarConfiguration: 0,
    photometricInterpretation: "MONOCHROME2",
    numberOfFrames: 1,
    windowCenter: 128,
    windowWidth: 256,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    transferSyntax: "1.2.840.10008.1.2.1",
    bigEndian: false,
    pixelDataOffset: 0,
    encapsulated: false,
    frameByteLength: 0,
    warnings: [],
  };
  const cur = new SliceCursor(source);
  cur.pos = 132;
  let pixelFound = false;
  for (let steps = 0; steps < 4096 && cur.pos + 8 <= source.size; steps++) {
    const groupHint = await source.readSlice(cur.pos, 2);
    const groupNum = new DataView(groupHint.buffer, groupHint.byteOffset, 2).getUint16(0, true);
    const inMeta = groupNum === 0x0002;
    const le = inMeta ? true : !idx.bigEndian;
    const implicit = !inMeta && idx.transferSyntax === IMPLICIT_VR_LE;
    const el = await readElementHeader(cur, le, implicit);
    if (!el) break;
    if (el.tag === 0x7fe00010) {
      idx.pixelDataOffset = cur.pos;
      idx.encapsulated = el.length === 0xffff_ffff;
      pixelFound = true;
      break;
    }
    if (el.length === 0xffff_ffff) {
      await skipUndefinedSequenceStream(cur, le);
      continue;
    }
    if (el.length <= 4096) {
      const data = await cur.read(el.length);
      applyDicomStreamMetadataTag(idx, el.tag, data, le);
    } else {
      cur.pos += el.length;
    }
  }
  if (!pixelFound) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "DICOM PixelData (7FE0,0010) not found.");
  }
  validateDicomPixelFormat(idx.photometricInterpretation, idx.planarConfiguration);
  assertDicomPixelBounds(
    idx.rows,
    idx.columns,
    idx.samplesPerPixel,
    Math.min(idx.numberOfFrames, 1),
  );
  const bytesPerSample = idx.bitsAllocated / 8;
  idx.frameByteLength = idx.rows * idx.columns * idx.samplesPerPixel * bytesPerSample;
  if (idx.encapsulated) {
    idx.encapsulatedRanges = await scanEncapsulatedRanges(
      source,
      idx.pixelDataOffset,
      Math.min(idx.numberOfFrames, MAX_DICOM_FRAMES_SCAN),
    );
    idx.numberOfFrames = Math.max(1, idx.encapsulatedRanges.length);
  }
  if (idx.numberOfFrames > 1) {
    idx.warnings.push(`DICOM contains ${idx.numberOfFrames} frames (all exposed as pages).`);
  }
  return idx;
}

/** Slices and decodes a single DICOM frame directly from a `RandomAccessSource`. */
export async function decodeDicomStreamFrame(
  source: RandomAccessSource,
  idx: DicomStreamIndex,
  frameIndex: number,
  decoder: DicomFrameDecoderFn,
): Promise<Uint8ClampedArray> {
  if (frameIndex < 0 || frameIndex >= idx.numberOfFrames) {
    throw new VellumError("INVALID_PAGE_INDEX", `Invalid DICOM frame index: ${frameIndex}`);
  }
  if (idx.encapsulated) {
    const range = idx.encapsulatedRanges?.[frameIndex];
    if (!range) throw new VellumError("DOCUMENT_OPEN_FAILED", "Missing encapsulated DICOM frame.");
    const raw = await source.readSlice(range.offset, range.length);
    const codec = getDicomTransferSyntaxCodec(idx.transferSyntax);
    if (!codec) {
      throw new VellumError("UNSUPPORTED_FORMAT", `Unsupported DICOM codec: ${idx.transferSyntax}`);
    }
    const decoded = await decoder(raw, codec);
    return new Uint8ClampedArray(decoded.rgba);
  }
  const offset = idx.pixelDataOffset + frameIndex * idx.frameByteLength;
  const raw = await source.readSlice(offset, idx.frameByteLength);
  if (idx.bigEndian && idx.bitsAllocated === 16) {
    for (let i = 0; i + 1 < raw.byteLength; i += 2) {
      const tmp = raw[i] ?? 0;
      raw[i] = raw[i + 1] ?? 0;
      raw[i + 1] = tmp;
    }
  }
  const frames = extractDicomFrames(
    raw,
    true,
    {
      rows: idx.rows,
      columns: idx.columns,
      bitsAllocated: idx.bitsAllocated,
      bitsStored: idx.bitsStored,
      highBit: idx.highBit,
      pixelRepresentation: idx.pixelRepresentation,
      samplesPerPixel: idx.samplesPerPixel,
      planarConfiguration: idx.planarConfiguration,
      photometricInterpretation: idx.photometricInterpretation,
      rescaleSlope: idx.rescaleSlope,
      rescaleIntercept: idx.rescaleIntercept,
    },
    1,
  );
  const framePixels = frames[0];
  if (!framePixels) throw new VellumError("DOCUMENT_OPEN_FAILED", "Empty DICOM frame pixels.");
  return renderDicomFrameRgba(
    framePixels,
    {
      rows: idx.rows,
      columns: idx.columns,
      bitsAllocated: idx.bitsAllocated,
      samplesPerPixel: idx.samplesPerPixel,
      planarConfiguration: idx.planarConfiguration,
      photometricInterpretation: idx.photometricInterpretation,
      rescaleSlope: idx.rescaleSlope,
      rescaleIntercept: idx.rescaleIntercept,
    },
    idx.windowCenter,
    idx.windowWidth,
  );
}

/** Builds the lightweight initial `DicomImageData` shell holding only Frame 0. */
export function buildStreamDicomImage(
  idx: DicomStreamIndex,
  frame0Rgba: Uint8ClampedArray,
): DicomImageData {
  return {
    rows: idx.rows,
    columns: idx.columns,
    bitsAllocated: idx.bitsAllocated,
    bitsStored: idx.bitsStored,
    highBit: idx.highBit,
    pixelRepresentation: idx.pixelRepresentation,
    samplesPerPixel: idx.samplesPerPixel,
    planarConfiguration: idx.planarConfiguration,
    photometricInterpretation: idx.photometricInterpretation,
    numberOfFrames: idx.numberOfFrames,
    windowCenter: idx.windowCenter,
    windowWidth: idx.windowWidth,
    rescaleSlope: idx.rescaleSlope,
    rescaleIntercept: idx.rescaleIntercept,
    rawPixels: new Uint8Array(0),
    frames: [],
    rgba: frame0Rgba,
    ...(idx.pixelSpacing ? { pixelSpacing: idx.pixelSpacing } : {}),
    ...(idx.pixelAspectRatio ? { pixelAspectRatio: idx.pixelAspectRatio } : {}),
    warnings: [...idx.warnings],
  };
}

/** Looks up or lazily decodes a DICOM stream frame using a bounded LRU map. */
export async function getCachedDicomStreamFrame(
  source: RandomAccessSource,
  idx: DicomStreamIndex,
  cache: Map<number, Uint8ClampedArray>,
  frameIndex: number,
  decoder: DicomFrameDecoderFn,
): Promise<Uint8ClampedArray> {
  const cached = cache.get(frameIndex);
  if (cached) {
    cache.delete(frameIndex);
    cache.set(frameIndex, cached);
    return cached;
  }
  const rgba = await decodeDicomStreamFrame(source, idx, frameIndex, decoder);
  cache.set(frameIndex, rgba);
  if (cache.size > MAX_DICOM_STREAM_CACHE_FRAMES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return rgba;
}
