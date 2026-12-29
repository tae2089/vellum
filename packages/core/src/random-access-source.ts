import { readDocumentResponse, resolveMaxDocumentBytes } from "./document-response.js";
import { VellumError } from "./errors.js";
import {
  checkLocalRead,
  DEFAULT_LOCAL_CHUNK_SIZE,
  readBlobInChunks,
  readLocalBuffer,
} from "./local-file-chunk-reader.js";
import { matchesContentRange } from "./range-chunk-helpers.js";
import {
  downloadHeaders,
  matchesVersion,
  type RangeVersion,
  rangeHeaders,
} from "./range-version.js";
import type { LoadDocumentOptions, LoadProgress } from "./types.js";

/** Prefix byte count read up front for adapter magic-header sniffing (64 KiB). */
export const RANDOM_ACCESS_HEADER_BYTES = 64 * 1024;

/** Default maximum permitted size for streaming/random-access documents (~4 GiB - 1). */
export const DEFAULT_MAX_STREAMING_DOCUMENT_BYTES = 0xffff_ffff;

/** Default chunk size (512 KiB) for HTTP 206 random-access slice caching. */
const DEFAULT_RANGE_SLICE_CHUNK_SIZE = 512 * 1024;
/** Maximum cached chunks retained by `createRangeRandomAccessSource` (16 MiB at 512 KiB). */
const DEFAULT_RANGE_CACHE_CHUNKS = 32;

export interface RandomAccessReadAllOptions {
  maxBytes?: number;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

/**
 * Uniform byte-range reader abstraction across in-memory `Uint8Array`, local `File`/`Blob`,
 * and remote HTTP `206 Range` resources so adapters can inspect a 64 KiB header and read
 * only required slices without loading multi-GB files into RAM (#3971, #3980).
 */
export interface RandomAccessSource {
  readonly kind: "bytes" | "blob" | "range";
  readonly size: number;
  readonly headerBytes: Uint8Array;
  readonly blob?: Blob;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly credentials?: RequestCredentials;
  readSlice(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
  readAll(options?: RandomAccessReadAllOptions): Promise<Uint8Array>;
  dispose?(): void;
}

export interface DocumentSizeBudgets {
  inMemoryMaxBytes: number;
  streamingMaxBytes: number;
}

/**
 * Resolves paired in-memory and streaming byte limits while preserving strict backwards
 * compatibility when callers explicitly specify `maxDocumentBytes` without `maxStreamingDocumentBytes`.
 */
export function resolveDocumentSizeBudgets(
  options?: Pick<LoadDocumentOptions, "maxDocumentBytes" | "maxStreamingDocumentBytes">,
): DocumentSizeBudgets {
  const inMemoryMaxBytes = resolveMaxDocumentBytes(options);
  const explicitStreaming = options?.maxStreamingDocumentBytes;
  if (
    typeof explicitStreaming === "number" &&
    Number.isFinite(explicitStreaming) &&
    explicitStreaming > 0
  ) {
    return { inMemoryMaxBytes, streamingMaxBytes: Math.floor(explicitStreaming) };
  }
  const hasExplicitInMemory =
    typeof options?.maxDocumentBytes === "number" &&
    Number.isFinite(options.maxDocumentBytes) &&
    options.maxDocumentBytes > 0;
  return {
    inMemoryMaxBytes,
    streamingMaxBytes: hasExplicitInMemory
      ? inMemoryMaxBytes
      : DEFAULT_MAX_STREAMING_DOCUMENT_BYTES,
  };
}

function clampSlice(size: number, offset: number, length: number): { start: number; end: number } {
  if (!Number.isFinite(offset) || !Number.isFinite(length) || length <= 0 || size <= 0) {
    return { start: 0, end: 0 };
  }
  const start = Math.max(0, Math.min(size, Math.floor(offset)));
  const end = Math.max(start, Math.min(size, Math.floor(offset + length)));
  return { start, end };
}

function checkMaterializeLimit(size: number, maxBytes?: number): number {
  const limit = maxBytes ?? DEFAULT_MAX_STREAMING_DOCUMENT_BYTES;
  if (size > limit) {
    throw new VellumError(
      "FETCH_FAILED",
      `Document size (${size} bytes) exceeds maximum allowed (${limit} bytes).`,
      { details: { sizeBytes: size, maxDocumentBytes: limit } },
    );
  }
  return limit;
}

/** Wraps an already-materialized `Uint8Array` as a zero-copy `RandomAccessSource`. */
export function createBytesRandomAccessSource(bytes: Uint8Array): RandomAccessSource {
  const headerBytes = bytes.subarray(0, Math.min(bytes.byteLength, RANDOM_ACCESS_HEADER_BYTES));
  return {
    kind: "bytes",
    size: bytes.byteLength,
    headerBytes,
    async readSlice(offset: number, length: number): Promise<Uint8Array> {
      const { start, end } = clampSlice(bytes.byteLength, offset, length);
      return start === end ? new Uint8Array(0) : bytes.subarray(start, end);
    },
    async readAll(options?: RandomAccessReadAllOptions): Promise<Uint8Array> {
      checkMaterializeLimit(bytes.byteLength, options?.maxBytes);
      options?.onProgress?.({ loaded: bytes.byteLength, total: bytes.byteLength, ratio: 1 });
      return bytes;
    },
  };
}

/** Wraps a local `Blob`/`File` as a lazy slice reader without loading the entire file. */
export function createBlobRandomAccessSource(
  blob: Blob,
  headerBytes: Uint8Array,
): RandomAccessSource {
  let activeBlob: Blob | undefined = blob;
  const totalSize = blob.size;
  return {
    kind: "blob",
    size: totalSize,
    headerBytes,
    get blob(): Blob | undefined {
      return activeBlob;
    },
    async readSlice(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
      const { start, end } = clampSlice(totalSize, offset, length);
      if (start === end) return new Uint8Array(0);
      if (end <= headerBytes.byteLength) return headerBytes.subarray(start, end);
      if (!activeBlob) {
        throw new VellumError("DOCUMENT_NOT_LOADED", "Random-access blob source was disposed.");
      }
      const buf = await readLocalBuffer(activeBlob.slice(start, end), signal);
      checkLocalRead(signal);
      return new Uint8Array(buf);
    },
    async readAll(options?: RandomAccessReadAllOptions): Promise<Uint8Array> {
      const maxBytes = checkMaterializeLimit(totalSize, options?.maxBytes);
      if (!activeBlob) {
        throw new VellumError("DOCUMENT_NOT_LOADED", "Random-access blob source was disposed.");
      }
      return readBlobInChunks(activeBlob, {
        maxDocumentBytes: maxBytes,
        chunkSize: DEFAULT_LOCAL_CHUNK_SIZE,
        signal: options?.signal,
        onProgress: options?.onProgress,
      });
    },
    dispose(): void {
      activeBlob = undefined;
    },
  };
}

export interface RangeRandomAccessOptions {
  url: string;
  size: number;
  headerBytes: Uint8Array;
  version?: RangeVersion;
  chunkSize?: number;
  maxCachedChunks?: number;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
}

function buildRangeRequestHeaders(
  headers: Record<string, string> | undefined,
  version: RangeVersion | undefined,
  start: number,
  end: number,
): Record<string, string> {
  const base = headers ? downloadHeaders(headers) : {};
  if (version) return { ...base, ...rangeHeaders(version, start, end) };
  return { ...base, range: `bytes=${start}-${end}` };
}

function storeCachedChunk(
  cache: Map<number, Uint8Array>,
  idx: number,
  data: Uint8Array,
  maxChunks: number,
): void {
  cache.set(idx, data);
  if (cache.size <= maxChunks) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}

/** Wraps an HTTP `206 Range`-capable URL with a bounded LRU chunk cache. */
export function createRangeRandomAccessSource(
  config: RangeRandomAccessOptions,
): RandomAccessSource {
  const { url, size, headerBytes, version, headers, credentials } = config;
  const fetchFn = config.fetchImpl ?? fetch;
  const chunkSize = Math.max(4096, Math.floor(config.chunkSize ?? DEFAULT_RANGE_SLICE_CHUNK_SIZE));
  const maxChunks = Math.max(2, Math.floor(config.maxCachedChunks ?? DEFAULT_RANGE_CACHE_CHUNKS));
  const cache = new Map<number, Uint8Array>();

  const fetchChunk = async (chunkIdx: number, signal?: AbortSignal): Promise<Uint8Array> => {
    const cached = cache.get(chunkIdx);
    if (cached) {
      cache.delete(chunkIdx);
      cache.set(chunkIdx, cached);
      return cached;
    }
    const start = chunkIdx * chunkSize;
    const end = Math.min(start + chunkSize, size) - 1;
    const res = await fetchFn(url, {
      ...(credentials ? { credentials } : {}),
      ...(signal ? { signal } : {}),
      headers: buildRangeRequestHeaders(headers, version, start, end),
    });
    if (res.status !== 206 || (version && !matchesVersion(res.headers, version))) {
      void res.body?.cancel?.().catch(() => {});
      throw new VellumError("FETCH_FAILED", `HTTP range request failed with status ${res.status}.`);
    }
    const data = await readDocumentResponse(res, end - start + 1, {
      maxRangeBytes: end - start + 1,
    });
    if (!matchesContentRange(res.headers.get("content-range"), start, end, size, data.byteLength)) {
      throw new VellumError("FETCH_FAILED", "Invalid Content-Range header in HTTP 206 response.");
    }
    storeCachedChunk(cache, chunkIdx, data, maxChunks);
    return data;
  };

  return {
    kind: "range",
    size,
    headerBytes,
    url,
    ...(headers ? { headers } : {}),
    ...(credentials ? { credentials } : {}),
    async readSlice(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
      const { start, end } = clampSlice(size, offset, length);
      if (start === end) return new Uint8Array(0);
      if (end <= headerBytes.byteLength) return headerBytes.subarray(start, end);
      const firstChunk = Math.floor(start / chunkSize);
      const lastChunk = Math.floor((end - 1) / chunkSize);
      if (firstChunk === lastChunk) {
        const chunk = await fetchChunk(firstChunk, signal);
        const rel = start - firstChunk * chunkSize;
        return chunk.subarray(rel, rel + (end - start));
      }
      const out = new Uint8Array(end - start);
      let cursor = start;
      while (cursor < end) {
        const idx = Math.floor(cursor / chunkSize);
        const chunk = await fetchChunk(idx, signal);
        const rel = cursor - idx * chunkSize;
        const copyLen = Math.min(chunk.byteLength - rel, end - cursor);
        if (copyLen <= 0) break;
        out.set(chunk.subarray(rel, rel + copyLen), cursor - start);
        cursor += copyLen;
      }
      return cursor < end ? out.subarray(0, cursor - start) : out;
    },
    async readAll(options?: RandomAccessReadAllOptions): Promise<Uint8Array> {
      const maxBytes = checkMaterializeLimit(size, options?.maxBytes);
      const out = new Uint8Array(size);
      let loaded = 0;
      for (let start = 0; start < size; start += chunkSize) {
        const len = Math.min(chunkSize, size - start);
        const part = await this.readSlice(start, len, options?.signal);
        if (loaded + part.byteLength > maxBytes)
          checkMaterializeLimit(loaded + part.byteLength, maxBytes);
        out.set(part, start);
        loaded += part.byteLength;
        options?.onProgress?.({ loaded, total: size, ratio: size > 0 ? loaded / size : 1 });
      }
      return out;
    },
    dispose(): void {
      cache.clear();
    },
  };
}
