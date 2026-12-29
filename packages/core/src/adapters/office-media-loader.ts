import type { RandomAccessSource } from "../random-access-source.js";
import type { LoadedDocumentSource } from "../types.js";
import type { OfficeBitmapCache } from "./office-bitmap-cache.js";
import { collectUnrenderableMediaWarnings } from "./office-image-bitmap.js";
import { mapWithConcurrency } from "./office-image-cache.js";
import type { ZipEntryMeta } from "./office-zip.js";
import { readZipEntryFromSource } from "./office-zip-stream.js";

/**
 * Returns true when `source` carries only a header prefix of a larger `RandomAccessSource`
 * (always use this instead of `!source.bytes`, since `source.bytes` holds the 64 KiB header).
 */
export function isStreamingRandomAccessSource(
  source: LoadedDocumentSource,
): source is LoadedDocumentSource & { randomAccess: RandomAccessSource } {
  return Boolean(source.randomAccess && source.bytes.byteLength < source.randomAccess.size);
}

/**
 * Lazily slices and inflates embedded Office media entries from a `RandomAccessSource` on a
 * per-page basis, dropping raw byte buffers as soon as `OfficeBitmapCache` finishes decoding.
 */
export class OfficeMediaLoader {
  readonly source: RandomAccessSource;
  readonly entriesByLower: ReadonlyMap<string, ZipEntryMeta>;
  private readonly inFlightCounts = new Map<string, number>();
  private readonly warnedPaths = new Set<string>();

  constructor(source: RandomAccessSource, entriesByLower: ReadonlyMap<string, ZipEntryMeta>) {
    this.source = source;
    this.entriesByLower = entriesByLower;
  }

  /** Reads a single deferred media entry directly from the archive on demand. */
  async readEntryBytes(path: string): Promise<Uint8Array | undefined> {
    const entry = this.entriesByLower.get(path.toLowerCase());
    if (!entry) return undefined;
    return readZipEntryFromSource(this.source, entry);
  }

  /**
   * Ensures all uncached `paths` are temporarily populated in `mediaMap` while `fn()` runs, then
   * removes keys whose reference count drops to zero so raw media bytes are freed immediately.
   */
  async withPageMedia<T>(
    paths: Iterable<string>,
    mediaMap: Map<string, Uint8Array>,
    bitmapCache: OfficeBitmapCache,
    onWarning: ((warning: string) => void) | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const path of paths) {
      if (!path || seen.has(path)) continue;
      seen.add(path);
      if (bitmapCache.resolveEntry(path).found || mediaMap.has(path)) continue;
      missing.push(path);
    }

    const acquiredKeys: string[] = [];
    const loadedForWarn = new Map<string, Uint8Array>();
    const pathsToWarn: string[] = [];

    try {
      await mapWithConcurrency(missing, 4, async (path) => {
        const entry = this.entriesByLower.get(path.toLowerCase());
        if (!entry) {
          if (!this.warnedPaths.has(path)) {
            this.warnedPaths.add(path);
            pathsToWarn.push(path);
          }
          return;
        }
        let bytes: Uint8Array;
        try {
          bytes = await readZipEntryFromSource(this.source, entry);
        } catch (err) {
          if (!this.warnedPaths.has(path)) {
            this.warnedPaths.add(path);
            const msg = err instanceof Error ? err.message : String(err);
            onWarning?.(`Failed to load embedded media ${path}: ${msg}`);
          }
          return;
        }
        if (!this.warnedPaths.has(path)) {
          this.warnedPaths.add(path);
          loadedForWarn.set(path, bytes);
          pathsToWarn.push(path);
        }
        this.acquireKey(mediaMap, acquiredKeys, path, bytes);
        if (entry.name !== path) {
          this.acquireKey(mediaMap, acquiredKeys, entry.name, bytes);
        }
      });

      if (onWarning && pathsToWarn.length > 0) {
        for (const w of collectUnrenderableMediaWarnings(pathsToWarn, loadedForWarn)) {
          onWarning(w);
        }
      }

      return await fn();
    } finally {
      for (const key of acquiredKeys) {
        const next = (this.inFlightCounts.get(key) ?? 1) - 1;
        if (next <= 0) {
          this.inFlightCounts.delete(key);
          mediaMap.delete(key);
        } else {
          this.inFlightCounts.set(key, next);
        }
      }
    }
  }

  private acquireKey(
    mediaMap: Map<string, Uint8Array>,
    acquiredKeys: string[],
    key: string,
    bytes: Uint8Array,
  ): void {
    const prev = this.inFlightCounts.get(key) ?? 0;
    this.inFlightCounts.set(key, prev + 1);
    if (!mediaMap.has(key)) mediaMap.set(key, bytes);
    acquiredKeys.push(key);
  }
}
