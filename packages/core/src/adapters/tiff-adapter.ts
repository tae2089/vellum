import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

import { validateTiffFormat } from "./tiff-decoder.js";
import { applyTiffOrientationRgba } from "./tiff-orientation.js";
import {
  decodeTiffRgbaAsync,
  decodeTiffRgbaSync,
  isSupportedTiffCompression,
} from "./tiff-tiles.js";

export { applyTiffOrientationRgba };

const TAG_IMAGE_WIDTH = 256;
const TAG_IMAGE_LENGTH = 257;
const TAG_BITS_PER_SAMPLE = 258;
const TAG_COMPRESSION = 259;
const TAG_PHOTOMETRIC = 262;
const TAG_ORIENTATION = 274;
const TAG_STRIP_OFFSETS = 273;
const TAG_SAMPLES_PER_PIXEL = 277;
const TAG_ROWS_PER_STRIP = 278;
const TAG_STRIP_BYTE_COUNTS = 279;
const TAG_PLANAR_CONFIGURATION = 284;
const TAG_PREDICTOR = 317;
const TAG_COLOR_MAP = 320;
const TAG_TILE_WIDTH = 322;
const TAG_TILE_LENGTH = 323;
const TAG_TILE_OFFSETS = 324;
const TAG_TILE_BYTE_COUNTS = 325;

const MAX_TIFF_PAGES = 512;
const MAX_TIFF_PAGE_PIXELS = 64_000_000;
const MAX_TIFF_TOTAL_PIXELS = 256_000_000;
export const MAX_TIFF_CACHE_PAGES = 16;

const COMPRESSION_NAMES: Record<number, string> = {
  4: "CCITT Group 4",
  5: "LZW",
  6: "JPEG (old)",
  7: "JPEG",
  8: "Deflate/ZIP",
  32946: "Deflate/ZIP",
};

export interface TiffPageData {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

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
  offsets: number[];
  counts: number[];
  expectedBytes: number;
  littleEndian: boolean;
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
  if (!isSupportedTiffCompression(compression)) {
    const label = COMPRESSION_NAMES[compression] ?? `code ${compression}`;
    throw new VellumError("UNSUPPORTED_FORMAT", `Unsupported TIFF compression: ${label}.`);
  }
  const predictor = getOne(TAG_PREDICTOR, 1);
  const width = getOne(TAG_IMAGE_WIDTH, 1);
  const height = getOne(TAG_IMAGE_LENGTH, 1);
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
  const photometric = getOne(TAG_PHOTOMETRIC, 2);
  const rawOrientation = getOne(TAG_ORIENTATION, 1);
  const orientation = rawOrientation >= 1 && rawOrientation <= 8 ? rawOrientation : 1;
  const planarConfiguration = getOne(TAG_PLANAR_CONFIGURATION, 1);
  const bpsValues = entries.has(TAG_BITS_PER_SAMPLE) ? readArr(TAG_BITS_PER_SAMPLE) : [1];
  const samplesPerPixel = getOne(TAG_SAMPLES_PER_PIXEL, photometric === 2 ? 3 : 1);
  const bitsPerSample = validateTiffFormat(
    bpsValues,
    photometric,
    planarConfiguration,
    samplesPerPixel,
  );
  const colorMap = entries.has(TAG_COLOR_MAP) ? readArr(TAG_COLOR_MAP) : undefined;
  const expectedBytes =
    bitsPerSample === 1
      ? Math.ceil(width / 8) * height
      : pixelCount * samplesPerPixel * Math.max(1, Math.ceil(bitsPerSample / 8));
  const layout = readTiffLayout(entries, getOne, readArr, height);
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
    offsets: layout.offsets,
    counts: layout.counts,
    expectedBytes,
    littleEndian,
  };
}

/** Decodes a single TIFF page lazily from its IFD descriptor (#411, #678, #731). */
export function decodeTiffPageDescriptor(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
): TiffPageData {
  const rgba = decodeTiffRgbaSync(bytes, desc);
  return applyTiffOrientationRgba(rgba, desc.width, desc.height, desc.orientation);
}

/** Async TIFF page decoder supporting Deflate/ZIP (8/32946) alongside all sync compressions (#731). */
export async function decodeTiffPageDescriptorAsync(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
): Promise<TiffPageData> {
  const rgba = await decodeTiffRgbaAsync(bytes, desc);
  return applyTiffOrientationRgba(rgba, desc.width, desc.height, desc.orientation);
}

export function isTiffMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const isLe = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const isBe = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return isLe || isBe;
}

/** Parses TIFF IFD metadata descriptors without eagerly decoding pixel strips (#411). */
export function parseTiffIfdDescriptors(bytes: Uint8Array): TiffPageDescriptor[] {
  if (!isTiffMagic(bytes)) {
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
    descriptors.push(buildIfdDescriptor(view, bytes, entries, littleEndian, cumulativePixels));
    ifdOffset = cursor + 4 <= bytes.length ? view.getUint32(cursor, littleEndian) : 0;
  }
  if (descriptors.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF document contains no readable pages.");
  }
  return descriptors;
}

/** Parses single- and multi-page TIFF binaries (sync: raw, PackBits, LZW, CCITT G3/G4, tiled). */
export function parseTiffIfds(bytes: Uint8Array): TiffPageData[] {
  return parseTiffIfdDescriptors(bytes).map((desc) => decodeTiffPageDescriptor(bytes, desc));
}

/** Parses TIFF binaries asynchronously including Deflate/ZIP (8/32946) compression (#731). */
export async function parseTiffIfdsAsync(bytes: Uint8Array): Promise<TiffPageData[]> {
  const descriptors = parseTiffIfdDescriptors(bytes);
  const out: TiffPageData[] = [];
  for (const desc of descriptors) out.push(await decodeTiffPageDescriptorAsync(bytes, desc));
  return out;
}

export class TiffDocumentAdapter implements DocumentAdapter {
  readonly id = "tiff";
  private sourceBytes: Uint8Array | null = null;
  private descriptors: TiffPageDescriptor[] = [];
  private readonly pageCache = new Map<number, Uint8ClampedArray>();
  private info: DocumentInfo | null = null;

  get cachedPageCount(): number {
    return this.pageCache.size;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    if (lowerMime === "image/tiff" || lowerName.endsWith(".tif") || lowerName.endsWith(".tiff")) {
      return true;
    }
    return isTiffMagic(bytes);
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    const descriptors = parseTiffIfdDescriptors(source.bytes);
    // Commit only after IFD parsing succeeds so failed loads preserve the active TIFF (#923).
    this.dispose();
    this.sourceBytes = source.bytes;
    this.descriptors = descriptors;
    this.info = {
      title: source.fileName || "TIFF Document",
      mimeType: source.mimeType || "image/tiff",
      pageCount: descriptors.length,
      pages: descriptors.map((p, idx) => {
        const swap = p.orientation >= 5 && p.orientation <= 8;
        return {
          pageIndex: idx,
          width: swap ? p.height : p.width,
          height: swap ? p.width : p.height,
          rotation: 0,
        };
      }),
      outline: [],
    };
    return this.info;
  }

  private async getOrDecodePageRgba(pageIndex: number): Promise<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  }> {
    const desc = this.descriptors[pageIndex];
    if (!desc || !this.sourceBytes) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF page index: ${pageIndex}`);
    }
    const swap = desc.orientation >= 5 && desc.orientation <= 8;
    const orientedW = swap ? desc.height : desc.width;
    const orientedH = swap ? desc.width : desc.height;
    const cached = this.pageCache.get(pageIndex);
    if (cached) {
      this.pageCache.delete(pageIndex);
      this.pageCache.set(pageIndex, cached);
      return { width: orientedW, height: orientedH, rgba: cached };
    }
    const decoded = await decodeTiffPageDescriptorAsync(this.sourceBytes, desc);
    this.pageCache.set(pageIndex, decoded.rgba);
    if (this.pageCache.size > MAX_TIFF_CACHE_PAGES) {
      const oldest = this.pageCache.keys().next().value;
      if (oldest !== undefined) this.pageCache.delete(oldest);
    }
    return decoded;
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const page = await this.getOrDecodePageRgba(pageIndex);
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? page.height : page.width) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? page.width : page.height) * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const temp = document.createElement("canvas");
    temp.width = page.width;
    temp.height = page.height;
    const tctx = temp.getContext("2d");
    if (!tctx) return;
    const safeRgba = new Uint8ClampedArray(page.rgba.byteLength);
    safeRgba.set(page.rgba);
    tctx.putImageData(new ImageData(safeRgba, page.width, page.height), 0, 0);

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const drawW = page.width * options.scale * dpr;
    const drawH = page.height * options.scale * dpr;
    ctx.drawImage(temp, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  dispose(): void {
    this.pageCache.clear();
    this.descriptors = [];
    this.sourceBytes = null;
    this.info = null;
  }
}
