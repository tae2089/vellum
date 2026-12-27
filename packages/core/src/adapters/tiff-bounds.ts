import { VellumError } from "../errors.js";

export const MAX_TIFF_PAGES = 512;
export const MAX_TIFF_PAGE_PIXELS = 64_000_000;
export const MAX_TIFF_TOTAL_PIXELS = 256_000_000;
/** Per-page raw decoded byte budget enforced alongside pixel limits (#1294). */
export const MAX_TIFF_PAGE_BYTES = 128 * 1024 * 1024;
/** Cumulative document raw decoded byte budget across all pages (#1294). */
export const MAX_TIFF_TOTAL_BYTES = 256 * 1024 * 1024;
/** Maximum supported SamplesPerPixel (Gray=1..2, Palette=1, RGB=3..4, CMYK=4). */
export const MAX_TIFF_SAMPLES_PER_PIXEL = 4;
/** Maximum allowed tile/strip chunk count per IFD (across all planes). */
export const MAX_TIFF_TILE_COUNT = 65_536;
export const MAX_TIFF_STRIP_COUNT = 65_536;
/** Maximum allowed values in a generic TIFF integer tag (ColorMap allows up to 3 * 65536). */
export const MAX_TIFF_TAG_VALUES = 65_536;
export const MAX_TIFF_COLOR_MAP_VALUES = 3 * 65_536;
/** Tile size floor matching common GeoTIFF/libtiff overview tiles. */
const MIN_TIFF_TILE_ALIGN_DIM = 256;

export function checkedMultiply(a: number, b: number, label: string): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF ${label} multiplier.`);
  }
  if (a === 0 || b === 0) return 0;
  if (a > Math.floor(Number.MAX_SAFE_INTEGER / b)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `TIFF ${label} overflows safe integer range.`);
  }
  return a * b;
}

export function assertTiffSamplesPerPixel(samplesPerPixel: number): void {
  if (
    !Number.isInteger(samplesPerPixel) ||
    samplesPerPixel < 1 ||
    samplesPerPixel > MAX_TIFF_SAMPLES_PER_PIXEL
  ) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported TIFF SamplesPerPixel: ${samplesPerPixel} (allowed 1..${MAX_TIFF_SAMPLES_PER_PIXEL}).`,
    );
  }
}

export function assertTiffPhotometricSamples(
  photometric: number,
  samplesPerPixel: number,
  bitsPerSample: number,
): void {
  assertTiffSamplesPerPixel(samplesPerPixel);
  if (bitsPerSample === 1 && samplesPerPixel !== 1) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported TIFF SamplesPerPixel ${samplesPerPixel} for 1-bit image.`,
    );
  }
  if (photometric === 0 || photometric === 1) {
    if (samplesPerPixel !== 1 && samplesPerPixel !== 2) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Unsupported TIFF SamplesPerPixel ${samplesPerPixel} for grayscale photometric ${photometric}.`,
      );
    }
    return;
  }
  if (photometric === 3) {
    if (samplesPerPixel !== 1) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Unsupported TIFF SamplesPerPixel ${samplesPerPixel} for palette image.`,
      );
    }
    return;
  }
  if (photometric === 2) {
    if (samplesPerPixel !== 3 && samplesPerPixel !== 4) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Unsupported TIFF SamplesPerPixel ${samplesPerPixel} for RGB image.`,
      );
    }
    return;
  }
  if (photometric === 5 && samplesPerPixel !== 4) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `CMYK TIFF requires exactly 4 samples/pixel (got ${samplesPerPixel}).`,
    );
  }
}

export function computeTiffExpectedBytes(
  width: number,
  height: number,
  samplesPerPixel: number,
  bitsPerSample: number,
): number {
  assertTiffSamplesPerPixel(samplesPerPixel);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF dimensions (${width}x${height}).`);
  }
  if (bitsPerSample === 1) {
    const rowBytes = Math.ceil(width / 8);
    return checkedMultiply(rowBytes, height, "bilevel byte size");
  }
  const bytesPerSample = Math.max(1, Math.ceil(bitsPerSample / 8));
  const pixels = checkedMultiply(width, height, "pixel count");
  const sampleCount = checkedMultiply(pixels, samplesPerPixel, "sample count");
  return checkedMultiply(sampleCount, bytesPerSample, "byte size");
}

export function assertTiffByteBudget(
  expectedBytes: number,
  cumulativeBytes?: { total: number },
  context = "page",
): void {
  if (
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes <= 0 ||
    expectedBytes > MAX_TIFF_PAGE_BYTES
  ) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF ${context} decoded byte size (${expectedBytes}) exceeds maximum memory limit (${MAX_TIFF_PAGE_BYTES}).`,
    );
  }
  if (cumulativeBytes) {
    if (expectedBytes > MAX_TIFF_TOTAL_BYTES - cumulativeBytes.total) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `TIFF document total decoded byte size exceeds maximum memory limit (${MAX_TIFF_TOTAL_BYTES}).`,
      );
    }
    cumulativeBytes.total += expectedBytes;
  }
}

function maxAlignedTileDim(imageDim: number): number {
  return Math.max(MIN_TIFF_TILE_ALIGN_DIM, Math.ceil(imageDim / 16) * 16);
}

export function assertTiffTileLayout(params: {
  width: number;
  height: number;
  tileWidth: number;
  tileLength: number;
  samplesPerPixel: number;
  bitsPerSample: number;
  planarConfiguration: number;
  offsetsLength: number;
  countsLength: number;
}): number {
  const {
    width,
    height,
    tileWidth,
    tileLength,
    samplesPerPixel,
    bitsPerSample,
    planarConfiguration,
    offsetsLength,
    countsLength,
  } = params;
  if (tileWidth <= 0 || tileLength <= 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Invalid TIFF tile dimensions (${tileWidth}x${tileLength}).`,
    );
  }
  const maxTileW = maxAlignedTileDim(width);
  const maxTileH = maxAlignedTileDim(height);
  if (tileWidth > maxTileW || tileLength > maxTileH) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tile dimensions (${tileWidth}x${tileLength}) exceed image-aligned limit (${maxTileW}x${maxTileH}).`,
    );
  }
  const tilePixels = checkedMultiply(tileWidth, tileLength, "tile pixel count");
  if (tilePixels > MAX_TIFF_PAGE_PIXELS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tile dimensions (${tileWidth}x${tileLength}) exceed maximum pixel limit.`,
    );
  }
  const tileBytes = computeTiffExpectedBytes(tileWidth, tileLength, samplesPerPixel, bitsPerSample);
  assertTiffByteBudget(tileBytes, undefined, "tile");
  const tilesAcross = Math.ceil(width / tileWidth);
  const tilesDown = Math.ceil(height / tileLength);
  const tilesPerPlane = checkedMultiply(tilesAcross, tilesDown, "tile count");
  const planes = planarConfiguration === 2 ? samplesPerPixel : 1;
  const expectedTiles = checkedMultiply(tilesPerPlane, planes, "planar tile count");
  if (expectedTiles > MAX_TIFF_TILE_COUNT) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tile count (${expectedTiles}) exceeds maximum limit (${MAX_TIFF_TILE_COUNT}).`,
    );
  }
  if (offsetsLength > expectedTiles || countsLength > expectedTiles) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tile tag count (${offsetsLength}/${countsLength}) exceeds expected tile count (${expectedTiles}).`,
    );
  }
  return expectedTiles;
}

export function assertTiffStripLayout(params: {
  height: number;
  rowsPerStrip: number;
  hasExplicitRowsPerStrip: boolean;
  samplesPerPixel: number;
  planarConfiguration: number;
  offsetsLength: number;
  countsLength: number;
}): number {
  const {
    height,
    rowsPerStrip,
    hasExplicitRowsPerStrip,
    samplesPerPixel,
    planarConfiguration,
    offsetsLength,
    countsLength,
  } = params;
  if (rowsPerStrip <= 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF RowsPerStrip: ${rowsPerStrip}.`);
  }
  const planes = planarConfiguration === 2 ? samplesPerPixel : 1;
  const effectiveRows = hasExplicitRowsPerStrip ? Math.min(rowsPerStrip, height) : 1;
  const maxStripsPerPlane = Math.ceil(height / effectiveRows);
  const maxStrips = checkedMultiply(maxStripsPerPlane, planes, "strip count");
  if (hasExplicitRowsPerStrip && maxStrips > MAX_TIFF_STRIP_COUNT) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF strip count (${maxStrips}) exceeds maximum limit (${MAX_TIFF_STRIP_COUNT}).`,
    );
  }
  if (offsetsLength > MAX_TIFF_STRIP_COUNT || countsLength > MAX_TIFF_STRIP_COUNT) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF strip tag count (${offsetsLength}/${countsLength}) exceeds maximum limit (${MAX_TIFF_STRIP_COUNT}).`,
    );
  }
  if (offsetsLength > maxStrips || countsLength > maxStrips) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF strip tag count (${offsetsLength}/${countsLength}) exceeds expected strip count (${maxStrips}).`,
    );
  }
  return maxStrips;
}

export function assertTiffDescriptorBounds(desc: {
  width: number;
  height: number;
  samplesPerPixel: number;
  bitsPerSample: number;
  expectedBytes: number;
  planarConfiguration: number;
  tileWidth?: number;
  tileLength?: number;
  offsets: readonly number[];
  counts: readonly number[];
}): void {
  const computed = computeTiffExpectedBytes(
    desc.width,
    desc.height,
    desc.samplesPerPixel,
    desc.bitsPerSample,
  );
  assertTiffByteBudget(computed, undefined, "page");
  assertTiffByteBudget(desc.expectedBytes, undefined, "page");
  if (desc.tileWidth && desc.tileLength) {
    assertTiffTileLayout({
      width: desc.width,
      height: desc.height,
      tileWidth: desc.tileWidth,
      tileLength: desc.tileLength,
      samplesPerPixel: desc.samplesPerPixel,
      bitsPerSample: desc.bitsPerSample,
      planarConfiguration: desc.planarConfiguration,
      offsetsLength: desc.offsets.length,
      countsLength: desc.counts.length,
    });
  }
}

export interface TiffIfdEntry {
  tag: number;
  type: number;
  count: number;
  valueOffset: number;
}

function resolveTagValueStart(
  view: DataView,
  bytes: Uint8Array,
  entry: TiffIfdEntry,
  totalBytes: number,
  littleEndian: boolean,
): number {
  const inlineSize = Math.min(totalBytes, 4);
  if (entry.valueOffset + inlineSize > bytes.length) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `TIFF tag ${entry.tag} entry exceeds file size.`);
  }
  const start =
    totalBytes <= 4 ? entry.valueOffset : view.getUint32(entry.valueOffset, littleEndian);
  if (start > bytes.length || totalBytes > bytes.length - start) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tag ${entry.tag} values exceed file bounds.`,
    );
  }
  return start;
}

export function readTiffIntValues(
  view: DataView,
  bytes: Uint8Array,
  entry: TiffIfdEntry,
  littleEndian: boolean,
  maxCount = MAX_TIFF_TAG_VALUES,
): number[] {
  if (entry.type !== 1 && entry.type !== 3 && entry.type !== 4) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Unsupported TIFF field type ${entry.type} for tag ${entry.tag}.`,
    );
  }
  if (entry.count > maxCount) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `TIFF tag ${entry.tag} value count (${entry.count}) exceeds limit (${maxCount}).`,
    );
  }
  const elemSize = entry.type === 3 ? 2 : entry.type === 4 ? 4 : 1;
  const totalBytes = checkedMultiply(entry.count, elemSize, `tag ${entry.tag} byte length`);
  const start = resolveTagValueStart(view, bytes, entry, totalBytes, littleEndian);
  const out: number[] = [];
  for (let i = 0; i < entry.count; i++) {
    const pos = start + i * elemSize;
    if (elemSize === 4) out.push(view.getUint32(pos, littleEndian));
    else if (elemSize === 2) out.push(view.getUint16(pos, littleEndian));
    else out.push(bytes[pos] ?? 0);
  }
  return out;
}
