import {
  RangeChunkReader,
  type RangeChunkReaderOptions,
  type RangeChunkReaderStats,
  type RangeResponseMeta,
} from "./range-chunk-reader.js";

export interface ByteRangeSegment {
  start: number;
  end: number;
}

export interface ProgressiveAvailabilityState {
  linearized: boolean;
  totalBytes: number;
  loadedBytes: number;
  rangeSupported: boolean;
  fallbackToFullGet: boolean;
  firstPageReady: boolean;
  availableRanges: ByteRangeSegment[];
}

export interface ProgressivePdfLoaderOptions extends RangeChunkReaderOptions {
  onStateChange?: (state: ProgressiveAvailabilityState) => void;
  onFirstChunkReady?: (firstChunk: Uint8Array, state: ProgressiveAvailabilityState) => void;
}

function mergeByteRanges(ranges: ByteRangeSegment[], next: ByteRangeSegment): ByteRangeSegment[] {
  if (next.end <= next.start) {
    return ranges;
  }
  const combined = [...ranges, next].sort((a, b) => a.start - b.start);
  const merged: ByteRangeSegment[] = [];
  for (const seg of combined) {
    const last = merged[merged.length - 1];
    if (last && seg.start <= last.end) {
      last.end = Math.max(last.end, seg.end);
    } else {
      merged.push({ start: seg.start, end: seg.end });
    }
  }
  return merged;
}

function computeLoadedBytes(ranges: ByteRangeSegment[]): number {
  let total = 0;
  for (const seg of ranges) {
    total += seg.end - seg.start;
  }
  return total;
}

/**
 * Coordinates progressive PDF streaming over `RangeChunkReader` with coalesced
 * byte-availability tracking suitable for PDFium `FX_FILEAVAIL` / `FX_DOWNLOADHINTS`.
 */
export class ProgressivePdfLoader {
  private readonly reader: RangeChunkReader;
  private readonly chunkSize: number;
  private readonly onStateChange?: (state: ProgressiveAvailabilityState) => void;
  private readonly onFirstChunkReady?: (
    firstChunk: Uint8Array,
    state: ProgressiveAvailabilityState,
  ) => void;
  private availableRanges: ByteRangeSegment[] = [];
  private totalBytes = 0;
  private linearized = false;
  private rangeSupported = false;
  private fallbackToFullGet = false;
  private firstPageReady = false;
  private initialized = false;

  constructor(options: ProgressivePdfLoaderOptions) {
    this.reader = new RangeChunkReader(options);
    this.chunkSize = Math.max(1024, Math.floor(options.chunkSize ?? 256 * 1024));
    this.onStateChange = options.onStateChange;
    this.onFirstChunkReady = options.onFirstChunkReady;
  }

  async init(): Promise<ProgressiveAvailabilityState> {
    if (this.initialized) {
      return this.getState();
    }
    const initResult = await this.reader.init();
    this.totalBytes = initResult.totalSize;
    this.linearized = initResult.linearized;
    this.rangeSupported = initResult.rangeSupported;
    this.fallbackToFullGet = !initResult.rangeSupported;

    const initialLength = this.rangeSupported
      ? Math.min(this.chunkSize, this.totalBytes)
      : this.totalBytes;
    const firstChunk =
      initialLength > 0 ? await this.reader.readSlice(0, initialLength) : new Uint8Array(0);
    if (firstChunk.byteLength > 0) {
      this.markAvailable(0, firstChunk.byteLength);
    }
    this.firstPageReady = firstChunk.byteLength > 0;
    this.initialized = true;
    const state = this.getState();
    this.onFirstChunkReady?.(firstChunk, state);
    this.onStateChange?.(state);
    return state;
  }

  isRangeAvailable(offset: number, size: number): boolean {
    if (size <= 0) return true;
    if (this.totalBytes <= 0 || offset < 0) return false;
    const targetStart = Math.floor(offset);
    const targetEnd = targetStart + Math.ceil(size);
    if (targetEnd > this.totalBytes) return false;
    if (this.fallbackToFullGet) {
      return this.reader.getStats().fallbackLoaded;
    }
    return this.availableRanges.some((seg) => seg.start <= targetStart && seg.end >= targetEnd);
  }

  async fetchRange(offset: number, length: number): Promise<Uint8Array> {
    if (!this.initialized) {
      await this.init();
    }
    const start = Math.max(0, Math.floor(offset));
    const reqLen = Math.max(0, Math.ceil(length));
    if (reqLen === 0 || start >= this.totalBytes) {
      return new Uint8Array(0);
    }
    const clampedLen = Math.min(reqLen, this.totalBytes - start);
    const slice = await this.reader.readSlice(start, clampedLen);
    const stats = this.reader.getStats();
    if (stats.fallbackLoaded) {
      this.rangeSupported = false;
      this.fallbackToFullGet = true;
      this.totalBytes = stats.totalSize;
      this.availableRanges = this.totalBytes > 0 ? [{ start: 0, end: this.totalBytes }] : [];
      this.onStateChange?.(this.getState());
    } else if (slice.byteLength > 0) {
      this.markAvailable(start, start + slice.byteLength);
      this.onStateChange?.(this.getState());
    }
    return slice;
  }

  getState(): ProgressiveAvailabilityState {
    return {
      linearized: this.linearized,
      totalBytes: this.totalBytes,
      loadedBytes: computeLoadedBytes(this.availableRanges),
      rangeSupported: this.rangeSupported,
      fallbackToFullGet: this.fallbackToFullGet,
      firstPageReady: this.firstPageReady,
      availableRanges: this.availableRanges.map((seg) => ({ ...seg })),
    };
  }

  getFullFallbackBytes(): Uint8Array | null {
    return this.reader.getFullFallbackBytes();
  }

  getResponseMeta(): RangeResponseMeta {
    return this.reader.getResponseMeta();
  }

  getStats(): RangeChunkReaderStats {
    return this.reader.getStats();
  }

  clear(): void {
    this.reader.clear();
    this.availableRanges = [];
    this.totalBytes = 0;
    this.linearized = false;
    this.rangeSupported = false;
    this.fallbackToFullGet = false;
    this.firstPageReady = false;
    this.initialized = false;
    this.onStateChange?.(this.getState());
  }

  private markAvailable(start: number, end: number): void {
    this.availableRanges = mergeByteRanges(this.availableRanges, { start, end });
  }
}
