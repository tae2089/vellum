import {
  checkImageHeaderBeforeDecode,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
} from "./canvas-limits.js";
import { jpegPhysicalPixelScale } from "./pptx/pptx-shape/jpeg-density.js";

/** Default per-document Office image bitmap LRU budget in total pixels (~128 MiB RGBA). */
export const DEFAULT_OFFICE_IMAGE_MAX_TOTAL_PIXELS = 32 * 1024 * 1024;
/** Default maximum concurrent image decodes per rendered Office page (#1611). */
export const DEFAULT_OFFICE_IMAGE_MAX_CONCURRENT_DECODES = 4;

export interface OfficeImageCacheOptions {
  maxTotalPixels?: number;
  maxConcurrentDecodes?: number;
}

export interface OfficeImageCacheStats {
  totalPixels: number;
  maxTotalPixels: number;
  cachedImages: number;
  uniqueDecodes: number;
  dedupHits: number;
  cacheHits: number;
  evictions: number;
  capRejections: number;
  peakConcurrentDecodes: number;
  warnings: string[];
}

export interface OfficeImageBatchResult {
  bitmaps: Map<string, ImageBitmap | null>;
  reasons: Map<string, string>;
  warnings: string[];
}

export type OfficeImageBatchDecoder = (
  mediaPath: string,
  raw: Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
  protectedKeys: ReadonlySet<string>,
) => Promise<{ bitmap: ImageBitmap | null; error?: string; reason?: string }>;

function fnv1a32(bytes: Uint8Array, seed: number, step: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < bytes.length; i += step) {
    hash ^= bytes[i] ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Computes a fast deterministic content fingerprint so identical embedded image
 * bytes referenced under multiple OOXML media paths are decoded once and shared.
 */
export function computeMediaContentKey(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const step = len <= 262_144 ? 1 : Math.max(1, Math.floor(len / 65_536));
  const h1 = fnv1a32(bytes, 0x811c9dc5, step);
  const h2 = fnv1a32(bytes, 0x9e3779b1, step);
  let tail = 0x85ebca6b;
  const tailStart = Math.max(0, len - 64);
  for (let i = tailStart; i < len; i++) {
    tail ^= bytes[i] ?? 0;
    tail = Math.imul(tail, 0xc2b2ae35) >>> 0;
  }
  return `${len}:${h1.toString(16)}:${h2.toString(16)}:${(tail >>> 0).toString(16)}`;
}

/** Runs `worker` over `items` with at most `limit` concurrent in-flight promises. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const concurrency = Math.max(1, Math.min(items.length, Math.floor(limit) || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runLane(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      const item = items[idx] as T;
      results[idx] = await worker(item, idx);
    }
  }

  const lanes: Promise<void>[] = [];
  for (let i = 0; i < concurrency; i++) {
    lanes.push(runLane());
  }
  await Promise.all(lanes);
  return results;
}

interface PixelScale {
  x: number;
  y: number;
}
const defaultPixelScale: Readonly<PixelScale> = { x: 72 / 96, y: 72 / 96 };
export type OfficeRasterImage = ImageBitmap | HTMLCanvasElement | OffscreenCanvas;
const bitmapPixelScales = new WeakMap<OfficeRasterImage, Readonly<PixelScale>>();

function pngPhysicalPixelScale(bytes: Uint8Array): PixelScale | undefined {
  if (bytes.byteLength < 8) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return;
  for (let offset = 8; offset + 12 <= bytes.byteLength; ) {
    const length = view.getUint32(offset);
    const kind = view.getUint32(offset + 4);
    const end = offset + length + 12;
    if (end > bytes.byteLength || kind === 0x49444154 || kind === 0x49454e44) return;
    if (kind === 0x70485973 && length === 9 && view.getUint8(offset + 16) === 1) {
      const x = view.getUint32(offset + 8);
      const y = view.getUint32(offset + 12);
      if (x && y) return { x: 72 / (0.0254 * x), y: 72 / (0.0254 * y) };
      return;
    }
    offset = end;
  }
}

/** ImageBitmap exposes pixel dimensions but not the physical density of the encoded image. */
export function rememberOfficeBitmapDensity(bitmap: ImageBitmap, bytes: Uint8Array): void {
  const scale = pngPhysicalPixelScale(bytes) ?? jpegPhysicalPixelScale(bytes);
  if (scale) bitmapPixelScales.set(bitmap, scale);
}

export function officeBitmapPointsPerPixel(bitmap: OfficeRasterImage): Readonly<PixelScale> {
  return bitmapPixelScales.get(bitmap) ?? defaultPixelScale;
}

/** Preserve a raster's physical size when making a resized, derived picture. */
export function preserveOfficeBitmapDensity(
  source: OfficeRasterImage,
  target: OfficeRasterImage,
): void {
  const scale = officeBitmapPointsPerPixel(source);
  if (target.width && target.height) {
    bitmapPixelScales.set(target, {
      x: scale.x * (source.width / target.width),
      y: scale.y * (source.height / target.height),
    });
  }
}

/** Computes exact bitmap pixel footprint using safe integer fallback. */
export function getBitmapPixels(bitmap: Pick<ImageBitmap, "width" | "height">): number {
  const w = Number.isFinite(bitmap.width) && bitmap.width > 0 ? Math.round(bitmap.width) : 0;
  const h = Number.isFinite(bitmap.height) && bitmap.height > 0 ? Math.round(bitmap.height) : 0;
  return w * h;
}

/** Checks header bounds before decoding against both global #1288 caps and per-document #1611 cap. */
export function validateOfficeImageBeforeDecode(
  mediaPath: string,
  bytes: Uint8Array,
  maxTotalPixels: number,
): { ok: true; pixels?: number } | { ok: false; reason: string; warning: string } {
  const header = checkImageHeaderBeforeDecode(bytes, {
    maxSidePx: MAX_RENDER_SIDE_PX,
    maxPixels: Math.min(MAX_RENDER_PIXELS, maxTotalPixels),
  });
  if (header.ok) {
    return header.pixels !== undefined ? { ok: true, pixels: header.pixels } : { ok: true };
  }
  if (header.oversized && header.pixels !== undefined && header.pixels <= MAX_RENDER_PIXELS) {
    return {
      ok: false,
      reason: "memory limit",
      warning: `Image ${mediaPath} (${header.width}x${header.height}, ${header.pixels} pixels) exceeds per-document Office image memory cap (${maxTotalPixels} pixels).`,
    };
  }
  return {
    ok: false,
    reason: header.oversized ? "size limit" : "invalid header",
    warning: `Image ${mediaPath}: ${header.warning}`,
  };
}

/**
 * Tracks LRU order, byte-content deduplication, total pixel footprint, concurrency,
 * and warnings for one committed Office document (#1611).
 */
export class OfficeImageLruState {
  readonly maxTotalPixels: number;
  readonly maxConcurrentDecodes: number;
  private readonly pixelSizes = new Map<string, number>();
  private readonly contentKeyToCanonical = new Map<string, string>();
  private readonly canonicalToContentKey = new Map<string, string>();
  private readonly aliasToCanonical = new Map<string, string>();
  private readonly warningSet = new Set<string>();
  private readonly reasonByPath = new Map<string, string>();
  private totalPixelsValue = 0;
  private activeDecodes = 0;
  uniqueDecodes = 0;
  dedupHits = 0;
  cacheHits = 0;
  evictions = 0;
  capRejections = 0;
  peakConcurrentDecodes = 0;

  constructor(options?: OfficeImageCacheOptions) {
    const rawPixels = options?.maxTotalPixels;
    this.maxTotalPixels =
      rawPixels !== undefined && Number.isFinite(rawPixels) && rawPixels > 0
        ? Math.floor(rawPixels)
        : DEFAULT_OFFICE_IMAGE_MAX_TOTAL_PIXELS;
    const rawConc = options?.maxConcurrentDecodes;
    this.maxConcurrentDecodes =
      rawConc !== undefined && Number.isFinite(rawConc) && rawConc >= 1
        ? Math.floor(rawConc)
        : DEFAULT_OFFICE_IMAGE_MAX_CONCURRENT_DECODES;
  }

  get totalPixels(): number {
    return this.totalPixelsValue;
  }

  resolveCanonical(path: string): string {
    return this.aliasToCanonical.get(path) ?? path;
  }

  findByContentKey(contentKey: string): string | undefined {
    return this.contentKeyToCanonical.get(contentKey);
  }

  registerAlias(aliasPath: string, canonicalPath: string): void {
    if (aliasPath !== canonicalPath) {
      this.aliasToCanonical.set(aliasPath, canonicalPath);
    }
  }

  registerContentKey(canonicalPath: string, contentKey: string | undefined): void {
    if (!contentKey) return;
    this.contentKeyToCanonical.set(contentKey, canonicalPath);
    this.canonicalToContentKey.set(canonicalPath, contentKey);
  }

  getReason(path: string): string | undefined {
    return this.reasonByPath.get(this.resolveCanonical(path)) ?? this.reasonByPath.get(path);
  }

  setReason(path: string, reason: string): void {
    this.reasonByPath.set(path, reason);
  }

  recordWarning(warning: string): void {
    this.warningSet.add(warning);
  }

  getWarnings(): string[] {
    return [...this.warningSet];
  }

  touch(canonicalPath: string): void {
    const size = this.pixelSizes.get(canonicalPath);
    if (size === undefined) return;
    this.pixelSizes.delete(canonicalPath);
    this.pixelSizes.set(canonicalPath, size);
  }

  trackEntry(canonicalPath: string, pixels: number): void {
    const prev = this.pixelSizes.get(canonicalPath);
    if (prev !== undefined) {
      this.totalPixelsValue -= prev;
      this.pixelSizes.delete(canonicalPath);
    }
    this.pixelSizes.set(canonicalPath, pixels);
    this.totalPixelsValue += pixels;
    this.reasonByPath.delete(canonicalPath);
  }

  evictFor(
    neededPixels: number,
    protectedKeys: ReadonlySet<string>,
    onEvict: (evictedKey: string) => void,
  ): boolean {
    if (neededPixels > this.maxTotalPixels) return false;
    while (this.totalPixelsValue + neededPixels > this.maxTotalPixels) {
      let victim: string | undefined;
      for (const key of this.pixelSizes.keys()) {
        if (!protectedKeys.has(key)) {
          victim = key;
          break;
        }
      }
      if (!victim) return false;
      this.removeKey(victim);
      this.evictions += 1;
      onEvict(victim);
    }
    return true;
  }

  removeKey(canonicalPath: string): void {
    const prev = this.pixelSizes.get(canonicalPath);
    if (prev !== undefined) {
      this.totalPixelsValue -= prev;
      this.pixelSizes.delete(canonicalPath);
    }
    const contentKey = this.canonicalToContentKey.get(canonicalPath);
    if (contentKey && this.contentKeyToCanonical.get(contentKey) === canonicalPath) {
      this.contentKeyToCanonical.delete(contentKey);
    }
    this.canonicalToContentKey.delete(canonicalPath);
    for (const [alias, target] of this.aliasToCanonical) {
      if (target === canonicalPath) this.aliasToCanonical.delete(alias);
    }
  }

  enterDecode(): void {
    this.uniqueDecodes += 1;
    this.activeDecodes += 1;
    if (this.activeDecodes > this.peakConcurrentDecodes) {
      this.peakConcurrentDecodes = this.activeDecodes;
    }
  }

  exitDecode(): void {
    this.activeDecodes = Math.max(0, this.activeDecodes - 1);
  }

  getStats(): OfficeImageCacheStats {
    return {
      totalPixels: this.totalPixelsValue,
      maxTotalPixels: this.maxTotalPixels,
      cachedImages: this.pixelSizes.size,
      uniqueDecodes: this.uniqueDecodes,
      dedupHits: this.dedupHits,
      cacheHits: this.cacheHits,
      evictions: this.evictions,
      capRejections: this.capRejections,
      peakConcurrentDecodes: this.peakConcurrentDecodes,
      warnings: [...this.warningSet],
    };
  }

  clear(): void {
    this.pixelSizes.clear();
    this.contentKeyToCanonical.clear();
    this.canonicalToContentKey.clear();
    this.aliasToCanonical.clear();
    this.reasonByPath.clear();
    this.totalPixelsValue = 0;
    this.activeDecodes = 0;
  }
}
