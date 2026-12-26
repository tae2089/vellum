import { VellumError } from "../errors.js";
import { validateTiffFormat } from "./tiff-decoder.js";
import { isSupportedTiffCompression } from "./tiff-tiles.js";

const TAG_NEW_SUBFILE_TYPE = 254;
const TAG_IMAGE_WIDTH = 256;
const TAG_IMAGE_LENGTH = 257;
const TAG_BITS_PER_SAMPLE = 258;
const TAG_COMPRESSION = 259;
const TAG_PHOTOMETRIC = 262;
const TAG_FILL_ORDER = 266;
const TAG_ORIENTATION = 274;
const TAG_STRIP_OFFSETS = 273;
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

const MAX_TIFF_PAGES = 512;
const MAX_TIFF_PAGE_PIXELS = 64_000_000;
const MAX_TIFF_TOTAL_PIXELS = 256_000_000;

const COMPRESSION_NAMES: Record<number, string> = {
  4: "CCITT Group 4",
  5: "LZW",
  6: "JPEG (old)",
  7: "JPEG",
  8: "Deflate/ZIP",
  32946: "Deflate/ZIP",
};

export interface TiffPageDescriptor {
  width: number;
  height: number;
  orientation: number;
  compression: number;
  predictor: number;
  photometric: number;
  planarConfiguration: number;
  samplesPerPixel: number;
  bitsPerSample: number;
  rowsPerStrip?: number;
  tileWidth?: number;
  tileLength?: number;
  colorMap?: number[];
  extraSamples?: number[];
  unsupportedReason?: string;
  offsets: number[];
  counts: number[];
  expectedBytes: number;
  littleEndian: boolean;
  fillOrder?: number;
  t4Options?: number;
}

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  valueOffset: number;
}

function readIntValues(
  view: DataView,
  bytes: Uint8Array,
  entry: IfdEntry,
  littleEndian: boolean,
): number[] {
  const elemSize = entry.type === 3 ? 2 : entry.type === 4 ? 4 : 1;
  const totalBytes = entry.count * elemSize;
  const start =
    totalBytes <= 4 ? entry.valueOffset : view.getUint32(entry.valueOffset, littleEndian);
  const out: number[] = [];
  for (let i = 0; i < entry.count; i++) {
    const pos = start + i * elemSize;
    if (pos + elemSize > bytes.length) break;
    if (elemSize === 4) out.push(view.getUint32(pos, littleEndian));
    else if (elemSize === 2) out.push(view.getUint16(pos, littleEndian));
    else out.push(bytes[pos] ?? 0);
  }
  return out;
}

function readTiffLayout(
  entries: Map<number, IfdEntry>,
  getOne: (tag: number, fallback: number) => number,
  readArr: (tag: number) => number[],
  height: number,
) {
  const isTiled = entries.has(TAG_TILE_WIDTH) && entries.has(TAG_TILE_OFFSETS);
  const tileWidth = isTiled ? getOne(TAG_TILE_WIDTH, 0) : undefined;
  const tileLength = isTiled ? getOne(TAG_TILE_LENGTH, tileWidth ?? 0) : undefined;
  const rowsPerStrip = !isTiled ? getOne(TAG_ROWS_PER_STRIP, height) : undefined;
  const offsets = readArr(isTiled ? TAG_TILE_OFFSETS : TAG_STRIP_OFFSETS);
  const counts = readArr(isTiled ? TAG_TILE_BYTE_COUNTS : TAG_STRIP_BYTE_COUNTS);
  if (offsets.length === 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      isTiled ? "TIFF page is missing tile offsets." : "TIFF page is missing strip offsets.",
    );
  }
  return { rowsPerStrip, tileWidth, tileLength, offsets, counts };
}

/** Inspect tile metadata only. Pixel decoding and its normal failures remain lazy. */
function hasIncompleteTiles(page: TiffPageDescriptor, byteLength: number): boolean {
  const { tileWidth, tileLength, samplesPerPixel, offsets, counts } = page;
  if (!tileWidth || !tileLength) return false;
  const tilesPerPlane = Math.ceil(page.width / tileWidth) * Math.ceil(page.height / tileLength);
  const planar = page.planarConfiguration === 2;
  const expected = tilesPerPlane * (planar ? samplesPerPixel : 1);
  if (offsets.length < expected || counts.length < expected) return true;

  // Raw tile scanlines are byte-aligned, including padded edge tiles. Compressed
  // tiles have variable lengths and can only be checked against the file bounds.
  const rowBits = tileWidth * page.bitsPerSample * (planar ? 1 : samplesPerPixel);
  const minimum = page.compression === 1 ? Math.ceil(rowBits / 8) * tileLength : 1;
  for (let i = 0; i < expected; i++) {
    const offset = offsets[i] ?? 0;
    const count = counts[i] ?? 0;
    if (!offset || count < minimum || offset + count > byteLength) return true;
  }
  return false;
}

function assertTiffDimensions(
  width: number,
  height: number,
  cumulativePixels: { total: number },
): number {
  const pixelCount = width * height;
  if (
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(pixelCount) ||
    pixelCount > MAX_TIFF_PAGE_PIXELS
  ) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF page dimensions (${width}x${height}) exceed maximum allowed pixel limit.`,
    );
  }
  cumulativePixels.total += pixelCount;
  if (cumulativePixels.total > MAX_TIFF_TOTAL_PIXELS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "TIFF document total pixel count exceeds maximum allowed memory limit.",
    );
  }
  return pixelCount;
}

function buildIfdDescriptor(
  view: DataView,
  bytes: Uint8Array,
  entries: Map<number, IfdEntry>,
  littleEndian: boolean,
  cumulativePixels: { total: number },
): TiffPageDescriptor {
  const getOne = (tag: number, fallback: number): number => {
    const e = entries.get(tag);
    return e ? (readIntValues(view, bytes, e, littleEndian)[0] ?? fallback) : fallback;
  };
  const readArr = (tag: number): number[] => {
    const e = entries.get(tag);
    return e ? readIntValues(view, bytes, e, littleEndian) : [];
  };
  const compression = getOne(TAG_COMPRESSION, 1);
  const unsupportedReason = isSupportedTiffCompression(compression)
    ? undefined
    : `Unsupported TIFF compression: ${COMPRESSION_NAMES[compression] ?? `code ${compression}`}.`;
  const predictor = getOne(TAG_PREDICTOR, 1);
  const width = getOne(TAG_IMAGE_WIDTH, 1);
  const height = getOne(TAG_IMAGE_LENGTH, 1);
  const pixelCount = assertTiffDimensions(width, height, cumulativePixels);
  const photometric = getOne(TAG_PHOTOMETRIC, 2);
  const rawOrientation = getOne(TAG_ORIENTATION, 1);
  const orientation = rawOrientation >= 1 && rawOrientation <= 8 ? rawOrientation : 1;
  const planarConfiguration = getOne(TAG_PLANAR_CONFIGURATION, 1);
  const bpsValues = entries.has(TAG_BITS_PER_SAMPLE) ? readArr(TAG_BITS_PER_SAMPLE) : [1];
  const samplesPerPixel = getOne(TAG_SAMPLES_PER_PIXEL, photometric === 2 ? 3 : 1);
  const bitsPerSample = unsupportedReason
    ? (bpsValues[0] ?? 8)
    : validateTiffFormat(bpsValues, photometric, planarConfiguration, samplesPerPixel);
  const colorMap = entries.has(TAG_COLOR_MAP) ? readArr(TAG_COLOR_MAP) : undefined;
  const extraSamples = entries.has(TAG_EXTRA_SAMPLES) ? readArr(TAG_EXTRA_SAMPLES) : undefined;
  const expectedBytes =
    bitsPerSample === 1
      ? Math.ceil(width / 8) * height
      : pixelCount * samplesPerPixel * Math.max(1, Math.ceil(bitsPerSample / 8));
  const layout: {
    offsets: number[];
    counts: number[];
    rowsPerStrip?: number;
    tileWidth?: number;
    tileLength?: number;
  } = unsupportedReason
    ? { offsets: [], counts: [] }
    : readTiffLayout(entries, getOne, readArr, height);
  return {
    width,
    height,
    orientation,
    compression,
    predictor,
    photometric,
    planarConfiguration,
    samplesPerPixel,
    bitsPerSample,
    ...(layout.rowsPerStrip ? { rowsPerStrip: layout.rowsPerStrip } : {}),
    ...(layout.tileWidth && layout.tileLength
      ? { tileWidth: layout.tileWidth, tileLength: layout.tileLength }
      : {}),
    ...(colorMap ? { colorMap } : {}),
    ...(extraSamples ? { extraSamples } : {}),
    ...(unsupportedReason ? { unsupportedReason } : {}),
    offsets: layout.offsets,
    counts: layout.counts,
    expectedBytes,
    littleEndian,
    fillOrder: getOne(TAG_FILL_ORDER, 1),
    t4Options: getOne(TAG_T4_OPTIONS, 0),
  };
}

export function isTiffMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const isLe = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const isBe = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return isLe || isBe;
}

/** Parses TIFF IFD metadata descriptors without eagerly decoding pixel strips (#411). */
export function parseTiffIfdDescriptors(bytes: Uint8Array): TiffPageDescriptor[] {
  return readTiffDirectory(bytes).descriptors;
}

export function readTiffDirectory(bytes: Uint8Array) {
  if (bytes.length < 8 || !isTiffMagic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid TIFF magic header.");
  }
  const littleEndian = bytes[0] === 0x49;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ifdOffset = view.getUint32(4, littleEndian);
  const visited = new Set<number>();
  const descriptors: TiffPageDescriptor[] = [];
  const cumulativePixels = { total: 0 };

  while (ifdOffset > 0 && ifdOffset + 2 <= bytes.length && descriptors.length < MAX_TIFF_PAGES) {
    if (visited.has(ifdOffset)) break;
    visited.add(ifdOffset);
    const entryCount = view.getUint16(ifdOffset, littleEndian);
    const entries = new Map<number, IfdEntry>();
    let cursor = ifdOffset + 2;
    for (let i = 0; i < entryCount && cursor + 12 <= bytes.length; i++) {
      entries.set(view.getUint16(cursor, littleEndian), {
        tag: view.getUint16(cursor, littleEndian),
        type: view.getUint16(cursor + 2, littleEndian),
        count: view.getUint32(cursor + 4, littleEndian),
        valueOffset: cursor + 8,
      });
      cursor += 12;
    }
    const subfileEntry = entries.get(TAG_NEW_SUBFILE_TYPE);
    const subfileType = subfileEntry
      ? (readIntValues(view, bytes, subfileEntry, littleEndian)[0] ?? 0)
      : 0;
    // Skip reduced-resolution thumbnail IFDs (NewSubfileType bit 0) (#1498).
    if ((subfileType & 1) === 0) {
      descriptors.push(buildIfdDescriptor(view, bytes, entries, littleEndian, cumulativePixels));
    }
    // A partial entry is not a next-IFD pointer. Only an explicit zero link
    // after the complete directory confirms that all pages were visited.
    if (cursor !== ifdOffset + 2 + entryCount * 12 || cursor + 4 > bytes.length) break;
    ifdOffset = view.getUint32(cursor, littleEndian);
  }
  if (descriptors.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF document contains no readable pages.");
  }
  return {
    descriptors,
    incomplete: ifdOffset !== 0,
    incompleteTiles: descriptors.some((page) => hasIncompleteTiles(page, bytes.length)),
  };
}
