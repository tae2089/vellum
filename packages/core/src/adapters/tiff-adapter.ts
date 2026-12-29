import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { AdapterLoad } from "./adapter-load.js";
import { decodeTiffPageWithFallback } from "./binary-wasm-helpers.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";
import {
  isTiffMagic,
  parseTiffIfdDescriptors,
  readTiffDirectory,
  type TiffPageDescriptor,
} from "./tiff-ifd.js";
import {
  decodeTiffStreamPage,
  isAnyTiffMagic,
  MAX_TIFF_STREAM_CACHE_PAGES,
  readTiffStreamDirectory,
} from "./tiff-ifd-stream.js";
import { applyTiffOrientationRgba } from "./tiff-orientation.js";
import { resolveTiffDisplaySize } from "./tiff-resolution.js";
import { decodeTiffRgbaAsync, decodeTiffRgbaSync } from "./tiff-tiles.js";

export {
  applyTiffOrientationRgba,
  isTiffMagic,
  parseTiffIfdDescriptors,
  resolveTiffDisplaySize,
  type TiffPageDescriptor,
};

export const MAX_TIFF_CACHE_PAGES = 16;

export interface TiffPageData {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** Decodes a single TIFF page lazily from its IFD descriptor (#411, #678, #731). */
export function decodeTiffPageDescriptor(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
  pageIndex = 0,
): TiffPageData {
  return decodeTiffPageWithFallback(bytes, desc, pageIndex, () => {
    const rgba = decodeTiffRgbaSync(bytes, desc);
    return applyTiffOrientationRgba(rgba, desc.width, desc.height, desc.orientation);
  });
}

/** Async TIFF page decoder supporting Deflate/ZIP (8/32946) alongside all sync compressions (#731). */
export async function decodeTiffPageDescriptorAsync(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
): Promise<TiffPageData> {
  const rgba = await decodeTiffRgbaAsync(bytes, desc);
  return applyTiffOrientationRgba(rgba, desc.width, desc.height, desc.orientation);
}

/** Parses single- and multi-page TIFF binaries (sync: raw, PackBits, LZW, CCITT G3/G4, tiled). */
export function parseTiffIfds(bytes: Uint8Array): TiffPageData[] {
  return parseTiffIfdDescriptors(bytes).map((desc, idx) =>
    decodeTiffPageDescriptor(bytes, desc, idx),
  );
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
  readonly supportsRandomAccess = true;
  private readonly loads = new AdapterLoad();
  private readonly renders = new WeakMap<HTMLCanvasElement, symbol>();
  private sourceBytes: Uint8Array | null = null;
  private streamSource: RandomAccessSource | null = null;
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
    return isAnyTiffMagic(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const streaming = isStreamingRandomAccessSource(source);
    let descriptors: TiffPageDescriptor[];
    let incomplete = false;
    let incompleteTiles = false;
    if (streaming) {
      const res = await readTiffStreamDirectory(source.randomAccess);
      descriptors = res.descriptors;
    } else {
      const res = readTiffDirectory(source.bytes);
      descriptors = res.descriptors;
      incomplete = res.incomplete;
      incompleteTiles = res.incompleteTiles;
    }
    check();
    const warnings = new Set<string>();
    if (incomplete) warnings.add(documentWarnings.tiffPages);
    if (incompleteTiles) warnings.add(documentWarnings.tiffTiles);
    for (const { compression, unsupportedReason } of descriptors) {
      if (!unsupportedReason) continue;
      warnings.add(
        compression === 6 || compression === 7
          ? documentWarnings.tiffJpeg
          : documentWarnings.tiffCompression,
      );
    }
    const info: DocumentInfo = {
      title: source.fileName || "TIFF Document",
      mimeType: source.mimeType || "image/tiff",
      pageCount: descriptors.length,
      pages: descriptors.map((p, idx) => {
        const display = resolveTiffDisplaySize(p);
        return {
          pageIndex: idx,
          width: display.width,
          height: display.height,
          rotation: 0,
        };
      }),
      outline: [],
      ...(warnings.size > 0 ? { warnings: [...warnings] } : {}),
    };
    // Commit only after IFD parsing succeeds so failed loads preserve the active TIFF (#923).
    check.commit(() => {
      this.pageCache.clear();
      this.sourceBytes = streaming ? null : source.bytes;
      this.streamSource = streaming ? source.randomAccess : null;
      this.descriptors = descriptors;
      this.info = info;
    });
    return info;
  }

  private async getOrDecodePageRgba(pageIndex: number): Promise<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  }> {
    const desc = this.descriptors[pageIndex];
    const page = this.info?.pages[pageIndex];
    if (!desc || (!this.sourceBytes && !this.streamSource) || !page) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid TIFF page index: ${pageIndex}`);
    }
    const cached = this.pageCache.get(pageIndex);
    if (cached) {
      this.pageCache.delete(pageIndex);
      this.pageCache.set(pageIndex, cached);
      // Cached buffers hold orientation-applied pixel dimensions (not DPI-scaled page size).
      const swap = desc.orientation >= 5 && desc.orientation <= 8;
      return {
        width: swap ? desc.height : desc.width,
        height: swap ? desc.width : desc.height,
        rgba: cached,
      };
    }
    const decoded = this.streamSource
      ? await decodeTiffStreamPage(this.streamSource, desc)
      : await decodeTiffPageDescriptorAsync(this.sourceBytes as Uint8Array, desc);
    if (desc !== this.descriptors[pageIndex]) return decoded;
    this.pageCache.set(pageIndex, decoded.rgba);
    const maxPages = this.streamSource ? MAX_TIFF_STREAM_CACHE_PAGES : MAX_TIFF_CACHE_PAGES;
    if (this.pageCache.size > maxPages) {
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
    const desc = this.descriptors[pageIndex];
    const render = Symbol();
    this.renders.set(canvas, render);
    if (desc?.unsupportedReason) {
      const display = resolveTiffDisplaySize(desc);
      const dpr =
        options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
      const cssW = Math.max(1, Math.round(display.width * options.scale));
      const cssH = Math.max(1, Math.round(display.height * options.scale));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#991b1b";
        ctx.font = `${Math.max(12, Math.round(14 * dpr))}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(
          `Page ${pageIndex + 1}: ${desc.unsupportedReason}`,
          canvas.width / 2,
          canvas.height / 2,
        );
      }
      return;
    }
    const page = await this.getOrDecodePageRgba(pageIndex);
    if (desc !== this.descriptors[pageIndex] || this.renders.get(canvas) !== render) return;
    const display = desc
      ? resolveTiffDisplaySize(desc)
      : { width: page.width, height: page.height };
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? display.height : display.width) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? display.width : display.height) * options.scale));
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
    const drawW = display.width * options.scale * dpr;
    const drawH = display.height * options.scale * dpr;
    ctx.drawImage(temp, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  dispose(): void {
    this.loads.invalidate();
    this.pageCache.clear();
    this.descriptors = [];
    this.sourceBytes = null;
    this.streamSource = null;
    this.info = null;
  }
}
