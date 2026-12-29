import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { MAX_TIFF_PAGE_PIXELS } from "./tiff-bounds.js";
import { MAX_TIFF_IFDS, type TiffPageDescriptor } from "./tiff-ifd.js";
import { applyTiffOrientationRgba } from "./tiff-orientation.js";
import { decodeTiffRgbaAsync, isSupportedTiffCompression } from "./tiff-tiles.js";

const TAG_NEW_SUBFILE_TYPE = 254;
const TAG_IMAGE_WIDTH = 256;
const TAG_IMAGE_LENGTH = 257;
const TAG_BITS_PER_SAMPLE = 258;
const TAG_COMPRESSION = 259;
const TAG_PHOTOMETRIC = 262;
const TAG_FILL_ORDER = 266;
const TAG_STRIP_OFFSETS = 273;
const TAG_ORIENTATION = 274;
const TAG_SAMPLES_PER_PIXEL = 277;
const TAG_ROWS_PER_STRIP = 278;
const TAG_STRIP_BYTE_COUNTS = 279;
const TAG_PLANAR_CONFIGURATION = 284;
const TAG_T4_OPTIONS = 292;
const TAG_PREDICTOR = 317;
const TAG_COLOR_MAP = 320;
const TAG_TILE_WIDTH = 322;
const TAG_TILE_LENGTH = 323;
const TAG_TILE_OFFSETS = 324;
const TAG_TILE_BYTE_COUNTS = 325;
const TAG_EXTRA_SAMPLES = 338;

const TYPE_SIZE: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  16: 8,
  17: 8,
  18: 8,
};

const COALESCE_GAP_BYTES = 64 * 1024;
const MAX_COALESCE_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_PAGE_BYTES = 64 * 1024 * 1024;

export const MAX_TIFF_STREAM_CACHE_PAGES = 4;

/** Returns true when `bytes` begins with a BigTIFF (`0x002B`) header. */
export function isBigTiffMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2b && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2b;
  return le || be;
}

/** Returns true for either classic TIFF (`0x002A`) or BigTIFF (`0x002B`). */
export function isAnyTiffMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const le =
    bytes[0] === 0x49 &&
    bytes[1] === 0x49 &&
    (bytes[2] === 0x2a || bytes[2] === 0x2b) &&
    bytes[3] === 0x00;
  const be =
    bytes[0] === 0x4d &&
    bytes[1] === 0x4d &&
    bytes[2] === 0x00 &&
    (bytes[3] === 0x2a || bytes[3] === 0x2b);
  return le || be;
}

interface RawIfdEntry {
  tag: number;
  type: number;
  count: number;
  rawValue: Uint8Array;
  valueOffset: number;
  inline: boolean;
}

interface TiffHeader {
  littleEndian: boolean;
  bigTiff: boolean;
  firstIfd: number;
}

function readU64Safe(view: DataView, off: number, le: boolean): number {
  const big = view.getBigUint64(off, le);
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "BigTIFF offset exceeds safe integer range.");
  }
  return Number(big);
}

async function readHeader(source: RandomAccessSource): Promise<TiffHeader> {
  if (source.size < 8) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF header is too short.");
  }
  const head = await source.readSlice(0, Math.min(16, source.size));
  const le = head[0] === 0x49 && head[1] === 0x49;
  const be = head[0] === 0x4d && head[1] === 0x4d;
  if (!le && !be) throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid TIFF byte order marker.");
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const magic = view.getUint16(2, le);
  if (magic === 0x002a) {
    return { littleEndian: le, bigTiff: false, firstIfd: view.getUint32(4, le) };
  }
  if (magic === 0x002b) {
    if (head.byteLength < 16 || view.getUint16(4, le) !== 8 || view.getUint16(6, le) !== 0) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid BigTIFF header.");
    }
    return { littleEndian: le, bigTiff: true, firstIfd: readU64Safe(view, 8, le) };
  }
  throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF magic: 0x${magic.toString(16)}.`);
}

function readScalarFromBytes(view: DataView, off: number, type: number, le: boolean): number {
  if (type === 1 || type === 2 || type === 6 || type === 7) return view.getUint8(off);
  if (type === 3 || type === 8) return view.getUint16(off, le);
  if (type === 4 || type === 9 || type === 18) return view.getUint32(off, le);
  if (type === 16 || type === 17) return readU64Safe(view, off, le);
  return view.getUint32(off, le);
}

async function readIfdEntryValues(
  source: RandomAccessSource,
  entry: RawIfdEntry,
  le: boolean,
  maxValues = 65_536,
): Promise<number[]> {
  const elemSize = TYPE_SIZE[entry.type] ?? 0;
  if (elemSize === 0 || entry.count === 0) return [];
  const count = Math.min(entry.count, maxValues);
  const totalBytes = count * elemSize;
  const buf = entry.inline
    ? entry.rawValue.subarray(0, totalBytes)
    : await source.readSlice(entry.valueOffset, totalBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    if (i * elemSize + elemSize > buf.byteLength) break;
    out.push(readScalarFromBytes(view, i * elemSize, entry.type, le));
  }
  return out;
}

function parseRawIfdEntry(
  body: Uint8Array,
  bv: DataView,
  base: number,
  bigTiff: boolean,
  le: boolean,
): RawIfdEntry {
  const inlineLimit = bigTiff ? 8 : 4;
  const tag = bv.getUint16(base, le);
  const type = bv.getUint16(base + 2, le);
  const valCount = bigTiff ? readU64Safe(bv, base + 4, le) : bv.getUint32(base + 4, le);
  const valFieldOff = bigTiff ? base + 12 : base + 8;
  const rawValue = body.subarray(valFieldOff, valFieldOff + inlineLimit);
  const elemSize = TYPE_SIZE[type] ?? 0;
  const inline = elemSize * valCount <= inlineLimit;
  const valueOffset = inline
    ? 0
    : bigTiff
      ? readU64Safe(bv, valFieldOff, le)
      : bv.getUint32(valFieldOff, le);
  return { tag, type, count: valCount, rawValue, valueOffset, inline };
}

async function readSingleIfd(
  source: RandomAccessSource,
  offset: number,
  header: TiffHeader,
): Promise<{ entries: Map<number, RawIfdEntry>; nextIfd: number }> {
  const le = header.littleEndian;
  const countSize = header.bigTiff ? 8 : 2;
  const entrySize = header.bigTiff ? 20 : 12;
  const nextSize = header.bigTiff ? 8 : 4;
  if (offset <= 0 || offset + countSize > source.size) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Corrupt TIFF IFD offset.");
  }
  const countBuf = await source.readSlice(offset, countSize);
  const cv = new DataView(countBuf.buffer, countBuf.byteOffset, countBuf.byteLength);
  const count = header.bigTiff ? readU64Safe(cv, 0, le) : cv.getUint16(0, le);
  if (count > 4096) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `TIFF IFD has too many entries (${count}).`);
  }
  const bodyOffset = offset + countSize;
  const bodyLen = count * entrySize + nextSize;
  if (bodyOffset + bodyLen > source.size) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated TIFF IFD directory.");
  }
  const body = await source.readSlice(bodyOffset, bodyLen);
  const bv = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const entries = new Map<number, RawIfdEntry>();
  for (let i = 0; i < count; i++) {
    const parsed = parseRawIfdEntry(body, bv, i * entrySize, header.bigTiff, le);
    entries.set(parsed.tag, parsed);
  }
  const nextOff = count * entrySize;
  const nextIfd = header.bigTiff ? readU64Safe(bv, nextOff, le) : bv.getUint32(nextOff, le);
  return { entries, nextIfd };
}

async function buildStreamDescriptor(
  source: RandomAccessSource,
  entries: Map<number, RawIfdEntry>,
  le: boolean,
): Promise<TiffPageDescriptor> {
  const getOne = async (tag: number, fallback: number) => {
    const e = entries.get(tag);
    if (!e) return fallback;
    const vals = await readIfdEntryValues(source, e, le, 1);
    return vals[0] ?? fallback;
  };
  const getArr = async (tag: number) => {
    const e = entries.get(tag);
    return e ? readIfdEntryValues(source, e, le) : [];
  };
  const width = await getOne(TAG_IMAGE_WIDTH, 1);
  const height = await getOne(TAG_IMAGE_LENGTH, 1);
  if (width <= 0 || height <= 0 || width * height > MAX_TIFF_PAGE_PIXELS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF page dimensions (${width}x${height}) exceed maximum allowed pixel limit.`,
    );
  }
  const compression = await getOne(TAG_COMPRESSION, 1);
  const photometric = await getOne(TAG_PHOTOMETRIC, 2);
  const samplesPerPixel = await getOne(TAG_SAMPLES_PER_PIXEL, photometric === 2 ? 3 : 1);
  const bpsArr = await getArr(TAG_BITS_PER_SAMPLE);
  const bitsPerSample = bpsArr[0] ?? 8;
  const isTiled = entries.has(TAG_TILE_OFFSETS);
  const offsets = await getArr(isTiled ? TAG_TILE_OFFSETS : TAG_STRIP_OFFSETS);
  const counts = await getArr(isTiled ? TAG_TILE_BYTE_COUNTS : TAG_STRIP_BYTE_COUNTS);
  const colorMap = entries.has(TAG_COLOR_MAP) ? await getArr(TAG_COLOR_MAP) : undefined;
  const extraSamples = entries.has(TAG_EXTRA_SAMPLES) ? await getArr(TAG_EXTRA_SAMPLES) : undefined;
  const orientationRaw = await getOne(TAG_ORIENTATION, 1);
  return {
    width,
    height,
    orientation: orientationRaw >= 1 && orientationRaw <= 8 ? orientationRaw : 1,
    compression,
    predictor: await getOne(TAG_PREDICTOR, 1),
    photometric,
    planarConfiguration: await getOne(TAG_PLANAR_CONFIGURATION, 1),
    samplesPerPixel,
    bitsPerSample,
    ...(isTiled
      ? {
          tileWidth: await getOne(TAG_TILE_WIDTH, 0),
          tileLength: await getOne(TAG_TILE_LENGTH, 0),
        }
      : { rowsPerStrip: await getOne(TAG_ROWS_PER_STRIP, height) }),
    ...(colorMap?.length ? { colorMap } : {}),
    ...(extraSamples?.length ? { extraSamples } : {}),
    ...(entries.has(TAG_FILL_ORDER) ? { fillOrder: await getOne(TAG_FILL_ORDER, 1) } : {}),
    ...(entries.has(TAG_T4_OPTIONS) ? { t4Options: await getOne(TAG_T4_OPTIONS, 0) } : {}),
    ...(!isSupportedTiffCompression(compression)
      ? { unsupportedReason: `Unsupported TIFF compression: code ${compression}.` }
      : {}),
    offsets,
    counts,
    expectedBytes: Math.ceil((width * bitsPerSample * samplesPerPixel) / 8) * height,
    littleEndian: le,
  };
}

/**
 * Walks classic TIFF (`0x002A`) and BigTIFF (`0x002B`) IFD chains via small `readSlice` calls
 * without touching strip/tile pixel payloads (#3973, #3988).
 */
export async function readTiffStreamDirectory(
  source: RandomAccessSource,
): Promise<{ descriptors: TiffPageDescriptor[]; bigTiff: boolean }> {
  const header = await readHeader(source);
  const visited = new Set<number>();
  const descriptors: TiffPageDescriptor[] = [];
  let cursor = header.firstIfd;
  while (cursor !== 0 && visited.size < MAX_TIFF_IFDS) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const { entries, nextIfd } = await readSingleIfd(source, cursor, header);
    const subfileEntry = entries.get(TAG_NEW_SUBFILE_TYPE);
    const subfileType = subfileEntry
      ? ((await readIfdEntryValues(source, subfileEntry, header.littleEndian, 1))[0] ?? 0)
      : 0;
    if ((subfileType & 1) === 0 || descriptors.length === 0) {
      descriptors.push(await buildStreamDescriptor(source, entries, header.littleEndian));
    }
    cursor = nextIfd;
  }
  if (descriptors.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF document contains no image pages.");
  }
  return { descriptors, bigTiff: header.bigTiff };
}

/**
 * Fetches only the strips/tiles required for a single TIFF page (coalescing adjacent byte ranges),
 * repacks them into a compact local buffer, and decodes via `decodeTiffRgbaAsync`.
 */
export async function decodeTiffStreamPage(
  source: RandomAccessSource,
  desc: TiffPageDescriptor,
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const totalBytes = desc.counts.reduce((sum, c) => sum + c, 0);
  if (totalBytes > MAX_STREAM_PAGE_BYTES) {
    throw new VellumError(
      "STREAMING_MEMORY_LIMIT_EXCEEDED",
      `TIFF page exceeds streaming decode budget (${MAX_STREAM_PAGE_BYTES} bytes).`,
      { details: { sizeBytes: totalBytes, maxDocumentBytes: MAX_STREAM_PAGE_BYTES } },
    );
  }
  const indices = desc.offsets
    .map((off, idx) => ({ idx, off, len: desc.counts[idx] ?? 0 }))
    .filter((item) => item.len > 0 && item.off + item.len <= source.size)
    .sort((a, b) => a.off - b.off);

  const localBuf = new Uint8Array(totalBytes);
  const localOffsets = new Array<number>(desc.offsets.length).fill(0);
  let writePos = 0;
  let i = 0;
  while (i < indices.length) {
    const first = indices[i];
    if (!first) break;
    const batchStart = first.off;
    let batchEnd = first.off + first.len;
    let j = i + 1;
    while (j < indices.length) {
      const next = indices[j];
      if (!next) break;
      const gap = next.off - batchEnd;
      if (gap > COALESCE_GAP_BYTES || next.off + next.len - batchStart > MAX_COALESCE_BYTES) break;
      batchEnd = Math.max(batchEnd, next.off + next.len);
      j++;
    }
    const chunk = await source.readSlice(batchStart, batchEnd - batchStart);
    for (let k = i; k < j; k++) {
      const item = indices[k];
      if (!item) continue;
      const rel = item.off - batchStart;
      localBuf.set(chunk.subarray(rel, rel + item.len), writePos);
      localOffsets[item.idx] = writePos;
      writePos += item.len;
    }
    i = j;
  }

  const localDesc: TiffPageDescriptor = { ...desc, offsets: localOffsets };
  const rgba = await decodeTiffRgbaAsync(localBuf, localDesc);
  return applyTiffOrientationRgba(rgba, desc.width, desc.height, desc.orientation);
}
