type BitmapMap = Map<string, ImageBitmap | null>;

/** One cache per committed document. Pending renders retain their original cache. */
export class OfficeBitmapCache extends Map<string, ImageBitmap | null> {
  private disposed = false;

  // Standalone renderers also accept plain Maps, which have no document lifecycle.
  static isDisposed(cache: BitmapMap): boolean {
    return cache instanceof OfficeBitmapCache && cache.disposed;
  }

  /** Keep the first successful decode when page renders request the same image concurrently. */
  static store(cache: BitmapMap, path: string, bitmap: ImageBitmap | null): ImageBitmap | null {
    if (OfficeBitmapCache.isDisposed(cache)) {
      bitmap?.close();
      return null;
    }
    const cached = cache.get(path);
    if (cached) {
      if (cached !== bitmap) bitmap?.close();
      return cached;
    }
    cache.set(path, bitmap);
    return bitmap;
  }

  dispose(): void {
    this.disposed = true;
    for (const bitmap of this.values()) bitmap?.close();
    this.clear();
  }
}
