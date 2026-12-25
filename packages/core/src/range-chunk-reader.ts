import { throwSizeLimitExceeded } from "./document-loader.js";
import { VellumError } from "./errors.js";
import {
  computeCachedByteRanges,
  isLinearizedPdfHeader,
  mergeRangeHeaders,
  readCachedSliceFromChunks,
  validateContentRangeHeader,
} from "./range-chunk-helpers.js";
import { redactUrlForError } from "./url-policy.js";

export { isLinearizedPdfHeader };

const DEFAULT_CHUNK_SIZE = 256 * 1024;
const DEFAULT_MAX_CACHED_CHUNKS = 32;

export interface RangeResponseMeta {
  contentType: string;
  contentDisposition: string | null;
}

export interface RangeChunkReaderOptions {
  url: string;
  chunkSize?: number;
  maxCachedChunks?: number;
  maxDocumentBytes?: number;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface RangeChunkReaderInitResult {
  totalSize: number;
  rangeSupported: boolean;
  linearized: boolean;
}

export interface RangeChunkReaderStats {
  totalSize: number;
  chunkSize: number;
  cachedChunks: number;
  rangeSupported: boolean;
  fallbackLoaded: boolean;
  bytesFetched: number;
  requestCount: number;
}

export class RangeChunkReader {
  private readonly url: string;
  private readonly chunkSize: number;
  private readonly maxCachedChunks: number;
  private readonly maxDocumentBytes: number | null;
  private readonly headers?: Record<string, string>;
  private readonly credentials?: RequestCredentials;
  private readonly signal?: AbortSignal;
  private readonly fetchFn: typeof fetch;

  private readonly cache = new Map<number, Uint8Array>();
  private readonly inFlight = new Map<number, Promise<Uint8Array>>();
  private fullBuffer: Uint8Array | null = null;
  private contentType = "";
  private contentDisposition: string | null = null;
  private etag: string | null = null;
  private generation = 0;
  private totalSize = 0;
  private rangeSupported = false;
  private linearized = false;
  private initialized = false;
  private bytesFetched = 0;
  private requestCount = 0;

  constructor(options: RangeChunkReaderOptions) {
    this.url = options.url;
    this.chunkSize = Math.max(1024, Math.floor(options.chunkSize ?? DEFAULT_CHUNK_SIZE));
    this.maxCachedChunks = Math.max(
      2,
      Math.floor(options.maxCachedChunks ?? DEFAULT_MAX_CACHED_CHUNKS),
    );
    this.maxDocumentBytes =
      typeof options.maxDocumentBytes === "number" &&
      Number.isFinite(options.maxDocumentBytes) &&
      options.maxDocumentBytes > 0
        ? Math.floor(options.maxDocumentBytes)
        : null;
    this.headers = options.headers;
    this.credentials = options.credentials;
    this.signal = options.signal;
    this.fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  getFullFallbackBytes(): Uint8Array | null {
    return this.fullBuffer;
  }

  getResponseMeta(): RangeResponseMeta {
    return { contentType: this.contentType, contentDisposition: this.contentDisposition };
  }

  getCachedRanges(): Array<{ start: number; end: number }> {
    return computeCachedByteRanges(
      this.cache.keys(),
      this.chunkSize,
      this.totalSize,
      this.fullBuffer !== null,
    );
  }

  readCachedSlice(offset: number, size: number): Uint8Array | null {
    return readCachedSliceFromChunks(
      this.cache,
      this.fullBuffer,
      this.chunkSize,
      this.totalSize,
      offset,
      size,
    );
  }
  hasCachedRange(offset: number, size: number): boolean {
    if (size <= 0) return true;
    if (this.totalSize <= 0 || offset < 0) return false;
    const s = Math.floor(offset);
    const e = s + Math.ceil(size);
    if (e > this.totalSize) return false;
    return this.fullBuffer
      ? true
      : this.getCachedRanges().some((seg) => seg.start <= s && seg.end >= e);
  }

  async init(): Promise<RangeChunkReaderInitResult> {
    if (this.initialized) {
      return {
        totalSize: this.totalSize,
        rangeSupported: this.rangeSupported,
        linearized: this.linearized,
      };
    }

    const gen = this.generation;
    const probe = await this.tryHeadProbe();
    this.assertGeneration(gen);
    if (probe) {
      this.captureMeta(probe.contentType, probe.contentDisposition);
      this.assertWithinSizeLimit(probe.totalSize);
    }
    if (probe?.acceptsRanges && probe.totalSize > 0) {
      this.totalSize = probe.totalSize;
      this.rangeSupported = true;
      const firstChunk = await this.fetchChunk(0);
      this.assertGeneration(gen);
      if (this.rangeSupported) {
        this.linearized = isLinearizedPdfHeader(firstChunk);
        this.initialized = true;
        return {
          totalSize: this.totalSize,
          rangeSupported: true,
          linearized: this.linearized,
        };
      }
      if (this.fullBuffer) {
        this.linearized = isLinearizedPdfHeader(this.fullBuffer);
        this.initialized = true;
        return {
          totalSize: this.totalSize,
          rangeSupported: false,
          linearized: this.linearized,
        };
      }
    }

    await this.loadFullFallback();
    this.assertGeneration(gen);
    this.initialized = true;
    return {
      totalSize: this.totalSize,
      rangeSupported: false,
      linearized: this.linearized,
    };
  }

  async readSlice(offset: number, length: number): Promise<Uint8Array> {
    if (!this.initialized) await this.init();
    const start = Math.max(0, Math.floor(offset));
    const requested = Math.max(0, Math.floor(length));
    if (start >= this.totalSize || requested === 0) return new Uint8Array(0);
    const end = Math.min(this.totalSize, start + requested);
    const actualLength = end - start;
    if (this.fullBuffer) return this.fullBuffer.slice(start, end);

    const out = new Uint8Array(actualLength);
    let written = 0;
    while (written < actualLength) {
      const cursor = start + written;
      const chunkIndex = Math.floor(cursor / this.chunkSize);
      const chunk = await this.fetchChunk(chunkIndex);
      const fallback = this.getFullBuffer();
      if (fallback) return fallback.slice(start, end);
      const chunkOffset = cursor - chunkIndex * this.chunkSize;
      const available = chunk.byteLength - chunkOffset;
      if (available <= 0) break;
      const toCopy = Math.min(available, actualLength - written);
      out.set(chunk.subarray(chunkOffset, chunkOffset + toCopy), written);
      written += toCopy;
    }
    return written === actualLength ? out : out.subarray(0, written);
  }

  getStats(): RangeChunkReaderStats {
    return {
      totalSize: this.totalSize,
      chunkSize: this.chunkSize,
      cachedChunks: this.cache.size,
      rangeSupported: this.rangeSupported,
      fallbackLoaded: this.fullBuffer !== null,
      bytesFetched: this.bytesFetched,
      requestCount: this.requestCount,
    };
  }

  clear(): void {
    this.generation += 1;
    this.etag = null;
    this.cache.clear();
    this.inFlight.clear();
    this.fullBuffer = null;
    this.contentType = "";
    this.contentDisposition = null;
    this.initialized = false;
    this.totalSize = 0;
    this.rangeSupported = false;
    this.linearized = false;
  }

  private getFullBuffer(): Uint8Array | null {
    return this.fullBuffer;
  }

  private assertGeneration(gen: number): void {
    if (this.generation !== gen) {
      throw new VellumError("FETCH_FAILED", "Range reader was cleared during request.");
    }
  }

  private checkEtag(resEtag: string | null): void {
    if (!resEtag) return;
    if (this.etag && this.etag !== resEtag) {
      this.cache.clear();
      throw new VellumError(
        "FETCH_FAILED",
        `ETag changed mid-download (${this.etag} -> ${resEtag}).`,
      );
    }
    this.etag = resEtag;
  }

  private captureMeta(contentType: string | null, contentDisposition: string | null): void {
    if (contentType) this.contentType = contentType;
    if (contentDisposition) this.contentDisposition = contentDisposition;
  }

  private assertWithinSizeLimit(sizeBytes: number): void {
    if (this.maxDocumentBytes !== null && sizeBytes > this.maxDocumentBytes) {
      throwSizeLimitExceeded(sizeBytes, this.maxDocumentBytes);
    }
  }

  private buildInit(extraHeaders?: Record<string, string>): RequestInit {
    const init: RequestInit = {};
    if (extraHeaders) init.headers = mergeRangeHeaders(this.headers, extraHeaders);
    else if (this.headers) init.headers = this.headers;
    if (this.credentials) init.credentials = this.credentials;
    if (this.signal) init.signal = this.signal;
    return init;
  }

  private async tryHeadProbe(): Promise<{
    acceptsRanges: boolean;
    totalSize: number;
    contentType: string | null;
    contentDisposition: string | null;
  } | null> {
    try {
      this.requestCount += 1;
      const res = await this.fetchFn(this.url, { ...this.buildInit(), method: "HEAD" });
      if (!res.ok) return null;
      const acceptRanges = (res.headers.get("accept-ranges") ?? "").toLowerCase();
      this.checkEtag(res.headers.get("etag"));
      const rawLength = Number(res.headers.get("content-length") ?? "0");
      const totalSize = Number.isFinite(rawLength) && rawLength > 0 ? Math.floor(rawLength) : 0;
      return {
        acceptsRanges: acceptRanges.includes("bytes"),
        totalSize,
        contentType: res.headers.get("content-type"),
        contentDisposition: res.headers.get("content-disposition"),
      };
    } catch {
      return null;
    }
  }

  private async fetchChunk(chunkIndex: number): Promise<Uint8Array> {
    const cached = this.cache.get(chunkIndex);
    if (cached) {
      this.cache.delete(chunkIndex);
      this.cache.set(chunkIndex, cached);
      return cached;
    }
    const pending = this.inFlight.get(chunkIndex);
    if (pending) return pending;
    const gen = this.generation;
    const promise = this.downloadChunk(chunkIndex, gen).finally(() => {
      if (this.generation === gen) this.inFlight.delete(chunkIndex);
    });
    this.inFlight.set(chunkIndex, promise);
    return promise;
  }

  private async downloadChunk(chunkIndex: number, gen: number): Promise<Uint8Array> {
    const start = chunkIndex * this.chunkSize;
    const end = Math.min(start + this.chunkSize - 1, this.totalSize - 1);
    this.requestCount += 1;
    const res = await this.fetchFn(this.url, this.buildInit({ range: `bytes=${start}-${end}` }));
    this.assertGeneration(gen);

    if (res.status === 200) {
      this.captureMeta(res.headers.get("content-type"), res.headers.get("content-disposition"));
      const rawLen = Number(res.headers.get("content-length") ?? "0");
      if (Number.isFinite(rawLen) && rawLen > 0) this.assertWithinSizeLimit(Math.floor(rawLen));
      const bytes = new Uint8Array(await res.arrayBuffer());
      this.assertGeneration(gen);
      this.assertWithinSizeLimit(bytes.byteLength);
      this.applyFullFallback(bytes);
      return bytes.subarray(start, Math.min(end + 1, bytes.byteLength));
    }

    if (res.status !== 206) {
      const safeUrl = redactUrlForError(this.url);
      throw new VellumError("FETCH_FAILED", `Range request failed (${res.status}) for ${safeUrl}`, {
        details: { status: res.status, start, end, url: safeUrl },
      });
    }
    this.checkEtag(res.headers.get("etag"));
    const chunk = new Uint8Array(await res.arrayBuffer());
    this.assertGeneration(gen);
    validateContentRangeHeader(
      this.url,
      res.headers.get("content-range") ?? "",
      start,
      end,
      this.totalSize,
      chunk.byteLength,
    );
    this.captureMeta(res.headers.get("content-type"), res.headers.get("content-disposition"));
    this.bytesFetched += chunk.byteLength;
    this.putCache(chunkIndex, chunk);
    return chunk;
  }

  private async loadFullFallback(): Promise<void> {
    const gen = this.generation;
    this.requestCount += 1;
    const res = await this.fetchFn(this.url, this.buildInit());
    this.assertGeneration(gen);
    if (!res.ok) {
      const safeUrl = redactUrlForError(this.url);
      throw new VellumError(
        "FETCH_FAILED",
        `Failed to fetch document (${res.status} ${res.statusText}): ${safeUrl}`,
        { details: { status: res.status, url: safeUrl } },
      );
    }
    this.captureMeta(res.headers.get("content-type"), res.headers.get("content-disposition"));
    const rawLen = Number(res.headers.get("content-length") ?? "0");
    if (Number.isFinite(rawLen) && rawLen > 0) this.assertWithinSizeLimit(Math.floor(rawLen));
    const bytes = new Uint8Array(await res.arrayBuffer());
    this.assertGeneration(gen);
    this.assertWithinSizeLimit(bytes.byteLength);
    this.applyFullFallback(bytes);
  }

  private applyFullFallback(bytes: Uint8Array): void {
    this.fullBuffer = bytes;
    this.totalSize = bytes.byteLength;
    this.rangeSupported = false;
    this.bytesFetched += bytes.byteLength;
    this.linearized = isLinearizedPdfHeader(bytes);
    this.cache.clear();
  }

  private putCache(chunkIndex: number, chunk: Uint8Array): void {
    this.cache.set(chunkIndex, chunk);
    while (this.cache.size > this.maxCachedChunks) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }
}
