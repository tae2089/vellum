import { VellumError } from "../errors.js";
import type { ProgressiveAvailabilityState } from "../progressive-pdf-loader.js";
import { DEFAULT_MAX_CACHED_CHUNKS } from "../range-chunk-reader.js";

/** Default chunk size (512 KiB) for local `Blob`/`File` PDFium availability streaming. */
export const DEFAULT_BLOB_AVAIL_CHUNK_SIZE = 512 * 1024;
/** Maximum temporary cache window (64 MiB) when a single page spans >64 chunks. */
export const MAX_EXPANDED_BLOB_CACHE_BYTES = 64 * 1024 * 1024;

export interface ProgressiveChunkSource {
  init(): Promise<ProgressiveAvailabilityState>;
  isRangeAvailable(offset: number, size: number): boolean;
  readCachedSlice(offset: number, size: number): Uint8Array | null;
  fetchRange(offset: number, size: number): Promise<Uint8Array>;
  materializeAll(): Promise<Uint8Array>;
  getState(): ProgressiveAvailabilityState;
  getStats(): { requestCount: number };
  getResponseMeta(): { contentDisposition: string | null };
  pinVersion(): void;
  setMaxCachedChunks?(maxChunks: number): void;
  clear(): void;
}

/**
 * Bounded LRU chunk reader over a local `File`/`Blob` using `Blob.slice()` so multi-GB PDFs
 * stream into PDFium `FPDFAvail_*` with zero full-file allocation (#3971, #3981).
 */
export class BlobChunkLoader implements ProgressiveChunkSource {
  private blob: Blob | null;
  private readonly chunkSize: number;
  private readonly baseMaxChunks: number;
  private maxChunks: number;
  private readonly totalBytes: number;
  private readonly cache = new Map<number, Uint8Array>();
  private requestCount = 0;
  private loadedBytes = 0;
  private firstPageReady = false;

  constructor(
    blob: Blob,
    chunkSize = DEFAULT_BLOB_AVAIL_CHUNK_SIZE,
    maxChunks = DEFAULT_MAX_CACHED_CHUNKS,
  ) {
    this.blob = blob;
    this.totalBytes = blob.size;
    this.chunkSize = Math.max(4096, Math.floor(chunkSize));
    this.baseMaxChunks = Math.max(4, Math.floor(maxChunks));
    this.maxChunks = this.baseMaxChunks;
  }

  get maxCachedChunks(): number {
    return this.maxChunks;
  }

  get cachedChunkCount(): number {
    return this.cache.size;
  }

  get cachedByteCount(): number {
    let total = 0;
    for (const chunk of this.cache.values()) total += chunk.byteLength;
    return total;
  }

  setMaxCachedChunks(limit: number): void {
    const cap = Math.max(
      this.baseMaxChunks,
      Math.floor(MAX_EXPANDED_BLOB_CACHE_BYTES / this.chunkSize),
    );
    this.maxChunks = Math.max(this.baseMaxChunks, Math.min(cap, Math.floor(limit)));
    this.evictExcess();
  }

  private evictExcess(): void {
    while (this.cache.size > this.maxChunks) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      const removed = this.cache.get(oldest);
      this.cache.delete(oldest);
      if (removed) this.loadedBytes = Math.max(0, this.loadedBytes - removed.byteLength);
    }
  }

  private chunkRange(idx: number): { start: number; end: number } {
    const start = idx * this.chunkSize;
    return { start, end: Math.min(start + this.chunkSize, this.totalBytes) };
  }

  async init(): Promise<ProgressiveAvailabilityState> {
    if (this.totalBytes > 0) {
      await this.fetchChunk(0);
      this.firstPageReady = true;
    }
    return this.getState();
  }

  private async fetchChunk(idx: number): Promise<Uint8Array> {
    const existing = this.cache.get(idx);
    if (existing) {
      this.cache.delete(idx);
      this.cache.set(idx, existing);
      return existing;
    }
    if (!this.blob) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "Blob streaming source was disposed.");
    }
    const { start, end } = this.chunkRange(idx);
    if (end <= start) return new Uint8Array(0);
    this.requestCount += 1;
    const data = new Uint8Array(await this.blob.slice(start, end).arrayBuffer());
    this.cache.set(idx, data);
    this.loadedBytes += data.byteLength;
    this.evictExcess();
    return data;
  }

  isRangeAvailable(offset: number, size: number): boolean {
    const start = Math.max(0, offset >>> 0);
    const len = Math.max(0, size >>> 0);
    const end = Math.min(this.totalBytes, start + len);
    if (end <= start) return true;
    const first = Math.floor(start / this.chunkSize);
    const last = Math.floor((end - 1) / this.chunkSize);
    for (let idx = first; idx <= last; idx++) {
      if (!this.cache.has(idx)) return false;
    }
    return true;
  }

  readCachedSlice(offset: number, size: number): Uint8Array | null {
    const start = Math.max(0, offset >>> 0);
    const len = Math.max(0, size >>> 0);
    const end = Math.min(this.totalBytes, start + len);
    if (end <= start) return new Uint8Array(0);
    if (!this.isRangeAvailable(start, end - start)) return null;
    const first = Math.floor(start / this.chunkSize);
    const last = Math.floor((end - 1) / this.chunkSize);
    if (first === last) {
      const chunk = this.cache.get(first);
      if (!chunk) return null;
      this.cache.delete(first);
      this.cache.set(first, chunk);
      const rel = start - first * this.chunkSize;
      return chunk.subarray(rel, rel + (end - start));
    }
    const out = new Uint8Array(end - start);
    let cursor = start;
    while (cursor < end) {
      const idx = Math.floor(cursor / this.chunkSize);
      const chunk = this.cache.get(idx);
      if (!chunk) return null;
      this.cache.delete(idx);
      this.cache.set(idx, chunk);
      const rel = cursor - idx * this.chunkSize;
      const copyLen = Math.min(chunk.byteLength - rel, end - cursor);
      if (copyLen <= 0) return null;
      out.set(chunk.subarray(rel, rel + copyLen), cursor - start);
      cursor += copyLen;
    }
    return out;
  }

  async fetchRange(offset: number, size: number): Promise<Uint8Array> {
    const start = Math.max(0, offset >>> 0);
    const len = Math.max(0, size >>> 0);
    const end = Math.min(this.totalBytes, start + len);
    if (end <= start) return new Uint8Array(0);
    const first = Math.floor(start / this.chunkSize);
    const last = Math.floor((end - 1) / this.chunkSize);
    const tasks: Promise<Uint8Array>[] = [];
    for (let idx = first; idx <= last; idx++) {
      if (!this.cache.has(idx)) tasks.push(this.fetchChunk(idx));
    }
    await Promise.all(tasks);
    return this.readCachedSlice(start, end - start) ?? new Uint8Array(0);
  }

  async materializeAll(): Promise<Uint8Array> {
    if (!this.blob) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "Blob streaming source was disposed.");
    }
    return new Uint8Array(await this.blob.arrayBuffer());
  }

  getState(): ProgressiveAvailabilityState {
    return {
      totalBytes: this.totalBytes,
      loadedBytes: this.loadedBytes,
      linearized: false,
      rangeSupported: true,
      fallbackToFullGet: false,
      firstPageReady: this.firstPageReady,
      availableRanges: [],
    };
  }

  getStats(): { requestCount: number } {
    return { requestCount: this.requestCount };
  }

  getResponseMeta(): { contentDisposition: string | null } {
    return { contentDisposition: null };
  }

  pinVersion(): void {
    // Local Blobs are immutable snapshots per File API spec.
  }

  clear(): void {
    this.cache.clear();
    this.blob = null;
    this.loadedBytes = 0;
    this.firstPageReady = false;
  }
}
