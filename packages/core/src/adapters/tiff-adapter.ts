import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

import { decodeTiffSamplesToRgba, mergeStripChunks, validateTiffFormat } from "./tiff-decoder.js";

const TAG_IMAGE_WIDTH = 256;
const TAG_IMAGE_LENGTH = 257;
const TAG_BITS_PER_SAMPLE = 258;
const TAG_COMPRESSION = 259;
const TAG_PHOTOMETRIC = 262;
const TAG_STRIP_OFFSETS = 273;
const TAG_SAMPLES_PER_PIXEL = 277;
const TAG_STRIP_BYTE_COUNTS = 279;
const TAG_PLANAR_CONFIGURATION = 284;
const TAG_COLOR_MAP = 320;
const TAG_TILE_WIDTH = 322;
const TAG_TILE_OFFSETS = 324;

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

export interface TiffPageData {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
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

function decodeIfdPage(
  view: DataView,
  bytes: Uint8Array,
  entries: Map<number, IfdEntry>,
  littleEndian: boolean,
  cumulativePixels: { total: number },
): TiffPageData {
  const getOne = (tag: number, fallback: number): number => {
    const e = entries.get(tag);
    if (!e) return fallback;
    return readIntValues(view, bytes, e, littleEndian)[0] ?? fallback;
  };
  if (entries.has(TAG_TILE_WIDTH) || entries.has(TAG_TILE_OFFSETS)) {
    throw new VellumError("UNSUPPORTED_FORMAT", "Tiled TIFF format is not supported.");
  }
  const compression = getOne(TAG_COMPRESSION, 1);
  if (compression !== 1 && compression !== 32773) {
    const label = COMPRESSION_NAMES[compression] ?? `code ${compression}`;
    throw new VellumError("UNSUPPORTED_FORMAT", `Unsupported TIFF compression: ${label}.`);
  }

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
  const planarConfiguration = getOne(TAG_PLANAR_CONFIGURATION, 1);
  const bpsEntry = entries.get(TAG_BITS_PER_SAMPLE);
  const bpsValues = bpsEntry ? readIntValues(view, bytes, bpsEntry, littleEndian) : [8];
  const samplesPerPixel = getOne(TAG_SAMPLES_PER_PIXEL, photometric === 2 ? 3 : 1);
  const bitsPerSample = validateTiffFormat(
    bpsValues,
    photometric,
    planarConfiguration,
    samplesPerPixel,
  );
  const colorMapEntry = entries.get(TAG_COLOR_MAP);
  const colorMap = colorMapEntry
    ? readIntValues(view, bytes, colorMapEntry, littleEndian)
    : undefined;
  const expectedBytes =
    bitsPerSample === 1
      ? Math.ceil(width / 8) * height
      : pixelCount * samplesPerPixel * Math.max(1, Math.ceil(bitsPerSample / 8));

  const offEntry = entries.get(TAG_STRIP_OFFSETS);
  const cntEntry = entries.get(TAG_STRIP_BYTE_COUNTS);
  const offsets = offEntry ? readIntValues(view, bytes, offEntry, littleEndian) : [];
  const counts = cntEntry ? readIntValues(view, bytes, cntEntry, littleEndian) : [];
  if (offsets.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF page is missing strip offsets.");
  }

  const stripChunks = offsets.map((off, i) => {
    const len = counts[i] ?? Math.max(0, bytes.length - off);
    if (off < 0 || off + len > bytes.length) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF strip data exceeds file length.");
    }
    return bytes.subarray(off, off + len);
  });
  const rawBytes = mergeStripChunks(stripChunks, compression, expectedBytes);
  const rgba = decodeTiffSamplesToRgba(rawBytes, {
    width,
    height,
    bitsPerSample,
    samplesPerPixel,
    photometric,
    planarConfiguration,
    littleEndian,
    ...(colorMap ? { colorMap } : {}),
  });

  return { width, height, rgba };
}

export function isTiffMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const isLe = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const isBe = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return isLe || isBe;
}

/** Parses baseline single- and multi-page TIFF binaries (1-bit bilevel, 8-bit, PackBits). */
export function parseTiffIfds(bytes: Uint8Array): TiffPageData[] {
  if (!isTiffMagic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid TIFF magic header.");
  }
  const littleEndian = bytes[0] === 0x49;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ifdOffset = view.getUint32(4, littleEndian);
  const visited = new Set<number>();
  const pages: TiffPageData[] = [];
  const cumulativePixels = { total: 0 };

  while (ifdOffset > 0 && ifdOffset + 2 <= bytes.length && pages.length < MAX_TIFF_PAGES) {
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
    pages.push(decodeIfdPage(view, bytes, entries, littleEndian, cumulativePixels));
    ifdOffset = cursor + 4 <= bytes.length ? view.getUint32(cursor, littleEndian) : 0;
  }

  if (pages.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "TIFF document contains no readable pages.");
  }
  return pages;
}

export class TiffDocumentAdapter implements DocumentAdapter {
  readonly id = "tiff";
  private pages: TiffPageData[] = [];
  private info: DocumentInfo | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    if (lowerMime === "image/tiff" || lowerName.endsWith(".tif") || lowerName.endsWith(".tiff")) {
      return true;
    }
    return isTiffMagic(bytes);
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    this.pages = parseTiffIfds(source.bytes);
    this.info = {
      title: source.fileName || "TIFF Document",
      mimeType: source.mimeType || "image/tiff",
      pageCount: this.pages.length,
      pages: this.pages.map((p, idx) => ({
        pageIndex: idx,
        width: p.width,
        height: p.height,
        rotation: 0,
      })),
      outline: [],
    };
    return this.info;
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF page index: ${pageIndex}`);
    }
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
    this.pages = [];
    this.info = null;
  }
}
