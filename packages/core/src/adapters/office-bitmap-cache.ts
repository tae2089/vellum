import {
  getBitmapPixels,
  type OfficeImageCacheOptions,
  type OfficeImageCacheStats,
  OfficeImageLruState,
} from "./office-image-cache.js";

type BitmapMap = Map<string, ImageBitmap | null>;

export interface OfficeBitmapStoreOptions {
  contentKey?: string;
  protectedKeys?: ReadonlySet<string>;
}

/** One LRU-bounded bitmap cache per committed document. Pending renders retain their original cache. */
export class OfficeBitmapCache extends Map<string, ImageBitmap | null> {
  private disposed = false;
  readonly lru: OfficeImageLruState;

  constructor(options?: OfficeImageCacheOptions) {
    super();
    this.lru = new OfficeImageLruState(options);
  }

  // Standalone renderers also accept plain Maps, which have no document lifecycle.
  static isDisposed(cache: BitmapMap): boolean {
    return cache instanceof OfficeBitmapCache && cache.disposed;
  }

  /** Looks up a cached entry by direct path or byte-content alias and updates LRU recency. */
  resolveEntry(path: string): { found: boolean; bitmap: ImageBitmap | null; canonical: string } {
    const canonical = this.lru.resolveCanonical(path);
    if (this.has(canonical)) {
      const value = super.get(canonical) ?? null;
      if (value) this.lru.touch(canonical);
      return { found: true, bitmap: value, canonical };
    }
    if (this.has(path)) {
      const value = super.get(path) ?? null;
      if (value) this.lru.touch(path);
      return { found: true, bitmap: value, canonical: path };
    }
    return { found: false, bitmap: null, canonical: path };
  }

  /** Finds an existing non-null cached bitmap sharing identical image bytes. */
  findByContentKey(contentKey: string): { canonical: string; bitmap: ImageBitmap } | null {
    const canonical = this.lru.findByContentKey(contentKey);
    if (!canonical) return null;
    const bmp = super.get(canonical);
    if (!bmp) {
      this.lru.removeKey(canonical);
      return null;
    }
    this.lru.touch(canonical);
    return { canonical, bitmap: bmp };
  }

  /** Keep the first successful decode when page renders request the same image concurrently. */
  static store(
    cache: BitmapMap,
    path: string,
    bitmap: ImageBitmap | null,
    options?: OfficeBitmapStoreOptions,
  ): ImageBitmap | null {
    if (OfficeBitmapCache.isDisposed(cache)) {
      bitmap?.close();
      return null;
    }
    const existing = cache.get(path);
    if (existing) {
      if (existing !== bitmap) bitmap?.close();
      if (cache instanceof OfficeBitmapCache) cache.lru.touch(path);
      return existing;
    }
    if (bitmap && cache instanceof OfficeBitmapCache) {
      return cache.storeBounded(path, bitmap, options);
    }
    cache.set(path, bitmap);
    return bitmap;
  }

  private storeBounded(
    path: string,
    bitmap: ImageBitmap,
    options?: OfficeBitmapStoreOptions,
  ): ImageBitmap | null {
    const pixels = getBitmapPixels(bitmap);
    const protectedKeys = options?.protectedKeys ?? new Set<string>();
    const fits = this.lru.evictFor(pixels, protectedKeys, (victim) => {
      const evicted = super.get(victim);
      super.delete(victim);
      evicted?.close();
    });
    if (!fits) {
      bitmap.close();
      this.lru.capRejections += 1;
      this.lru.setReason(path, "memory limit");
      this.lru.recordWarning(
        `Image ${path} (${bitmap.width}x${bitmap.height}, ${pixels} pixels) could not fit in the per-document Office image cache (${this.lru.maxTotalPixels} pixels max).`,
      );
      return null;
    }
    super.set(path, bitmap);
    this.lru.trackEntry(path, pixels);
    this.lru.registerContentKey(path, options?.contentKey);
    return bitmap;
  }

  getStats(): OfficeImageCacheStats {
    return this.lru.getStats();
  }

  getWarnings(): string[] {
    return this.lru.getWarnings();
  }

  getReason(path: string): string | undefined {
    return this.lru.getReason(path);
  }

  dispose(): void {
    this.disposed = true;
    for (const bitmap of this.values()) bitmap?.close();
    this.clear();
    this.lru.clear();
  }
}
