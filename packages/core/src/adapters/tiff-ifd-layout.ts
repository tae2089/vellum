import { VellumError } from "../errors.js";
import {
  assertTiffStripLayout,
  assertTiffTileLayout,
  type TiffIfdEntry as IfdEntry,
  MAX_TIFF_PAGE_PIXELS,
  MAX_TIFF_STRIP_COUNT,
  MAX_TIFF_TILE_COUNT,
  MAX_TIFF_TOTAL_PIXELS,
} from "./tiff-bounds.js";

const TAG_ROWS_PER_STRIP = 278;
const TAG_STRIP_OFFSETS = 273;
const TAG_STRIP_BYTE_COUNTS = 279;
const TAG_TILE_WIDTH = 322;
const TAG_TILE_LENGTH = 323;
const TAG_TILE_OFFSETS = 324;
const TAG_TILE_BYTE_COUNTS = 325;

export function assertOffsetsPresent(
  entries: Map<number, IfdEntry>,
  unsupportedReason: string | undefined,
): void {
  if (unsupportedReason) return;
  const isTiled =
    entries.has(TAG_TILE_WIDTH) || entries.has(TAG_TILE_LENGTH) || entries.has(TAG_TILE_OFFSETS);
  if (!entries.has(isTiled ? TAG_TILE_OFFSETS : TAG_STRIP_OFFSETS)) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      isTiled ? "TIFF page is missing tile offsets." : "TIFF page is missing strip offsets.",
    );
  }
}

export function assertTiffDimensions(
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

export function readTiffLayout(params: {
  entries: Map<number, IfdEntry>;
  getOne: (tag: number, fallback: number) => number;
  readArr: (tag: number, maxCount?: number) => number[];
  width: number;
  height: number;
  samplesPerPixel: number;
  bitsPerSample: number;
  planarConfiguration: number;
}) {
  const { entries, getOne, readArr, width, height, samplesPerPixel, bitsPerSample } = params;
  const isTiled =
    entries.has(TAG_TILE_WIDTH) || entries.has(TAG_TILE_LENGTH) || entries.has(TAG_TILE_OFFSETS);
  const tileWidth = isTiled ? getOne(TAG_TILE_WIDTH, 0) : undefined;
  const tileLength = isTiled ? getOne(TAG_TILE_LENGTH, tileWidth ?? 0) : undefined;
  const hasExplicitRowsPerStrip = entries.has(TAG_ROWS_PER_STRIP);
  const rowsPerStrip = !isTiled ? getOne(TAG_ROWS_PER_STRIP, height) : undefined;
  const chunkLimit = isTiled ? MAX_TIFF_TILE_COUNT : MAX_TIFF_STRIP_COUNT;
  const offsets = readArr(isTiled ? TAG_TILE_OFFSETS : TAG_STRIP_OFFSETS, chunkLimit);
  const counts = readArr(isTiled ? TAG_TILE_BYTE_COUNTS : TAG_STRIP_BYTE_COUNTS, chunkLimit);
  if (offsets.length === 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      isTiled ? "TIFF page is missing tile offsets." : "TIFF page is missing strip offsets.",
    );
  }
  if (isTiled) {
    assertTiffTileLayout({
      width,
      height,
      tileWidth: tileWidth ?? 0,
      tileLength: tileLength ?? 0,
      samplesPerPixel,
      bitsPerSample,
      planarConfiguration: params.planarConfiguration,
      offsetsLength: offsets.length,
      countsLength: counts.length,
    });
  } else {
    assertTiffStripLayout({
      height,
      rowsPerStrip: rowsPerStrip ?? height,
      hasExplicitRowsPerStrip,
      samplesPerPixel,
      planarConfiguration: params.planarConfiguration,
      offsetsLength: offsets.length,
      countsLength: counts.length,
    });
  }
  return { rowsPerStrip, tileWidth, tileLength, offsets, counts };
}

/** Inspect tile metadata only. Pixel decoding and its normal failures remain lazy. */
export function hasIncompleteTiles(
  page: {
    width: number;
    height: number;
    tileWidth?: number;
    tileLength?: number;
    samplesPerPixel: number;
    bitsPerSample: number;
    planarConfiguration: number;
    compression: number;
    offsets: number[];
    counts: number[];
  },
  byteLength: number,
): boolean {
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
