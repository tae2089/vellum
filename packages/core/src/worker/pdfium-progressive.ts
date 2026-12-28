import { VellumError } from "../errors.js";
import { type ByteRangeSegment, ProgressivePdfLoader } from "../progressive-pdf-loader.js";
import { DEFAULT_MAX_CACHED_CHUNKS } from "../range-chunk-reader.js";
import { createPdfiumAvailSession, type PdfiumAvailSession } from "./pdfium-avail.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { mayHaveUserUnit } from "./pdfium-user-unit.js";
import { withWasmBuffers } from "./wasm-memory.js";

const MAX_AVAIL_ROUNDS = 48;

export interface ProgressivePdfStats {
  active: boolean;
  linearized: boolean;
  totalBytes: number;
  loadedBytes: number;
  requestCount: number;
  rangeSupported: boolean;
  fallbackToFullGet: boolean;
  firstPageReady: boolean;
}

export interface ProgressiveOpenParams {
  url: string;
  fileName?: string;
  password?: string;
  chunkSize?: number;
  maxDocumentBytes?: number;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
}

/** Coalesces overlapping or adjacent `FX_DOWNLOADHINTS` byte ranges clamped to `totalBytes`. */
export function coalesceRequestedSegments(
  segments: readonly ByteRangeSegment[],
  totalBytes: number,
  alignChunkSize = 0,
): ByteRangeSegment[] {
  const normalized: ByteRangeSegment[] = [];
  for (const s of segments) {
    const start = Math.max(0, Math.floor(s.start));
    const end = Math.min(totalBytes, Math.ceil(s.end));
    if (end <= start) continue;
    if (alignChunkSize > 0) {
      const aStart = Math.floor(start / alignChunkSize) * alignChunkSize;
      const aEnd = Math.min(totalBytes, Math.ceil(end / alignChunkSize) * alignChunkSize);
      normalized.push({ start: aStart, end: aEnd });
    } else {
      normalized.push({ start, end });
    }
  }
  normalized.sort((a, b) => a.start - b.start);
  const merged: ByteRangeSegment[] = [];
  for (const seg of normalized) {
    const last = merged[merged.length - 1];
    if (last && seg.start <= last.end) last.end = Math.max(last.end, seg.end);
    else merged.push({ start: seg.start, end: seg.end });
  }
  return merged;
}

function exceedsCache(segments: ByteRangeSegment[], chunkSize: number) {
  const chunks = segments.reduce(
    (count, seg) => count + Math.ceil((seg.end - seg.start) / chunkSize),
    0,
  );
  return chunks > DEFAULT_MAX_CACHED_CHUNKS;
}

export class ProgressivePdfSession {
  private readonly loader: ProgressivePdfLoader;
  private readonly avail: PdfiumAvailSession;
  private readonly chunkSize: number;
  private readonly totalBytes: number;
  private destroyed = false;
  private requestsAtClose = 0;

  private constructor(
    loader: ProgressivePdfLoader,
    avail: PdfiumAvailSession,
    totalBytes: number,
    chunkSize: number,
  ) {
    this.loader = loader;
    this.avail = avail;
    this.totalBytes = totalBytes;
    this.chunkSize = chunkSize;
  }

  /**
   * Attempts to open a remote URL PDF using HTTP 206 Range requests + PDFium `FPDFAvail_*`.
   * Returns `{ session, docHandle }` on success, or `{ fallbackBytes }` when Range/linearization
   * is unsupported so callers can fall back to standard in-memory open.
   */
  static async open(
    pdfium: PdfiumModule,
    params: ProgressiveOpenParams,
  ): Promise<
    | { ok: true; session: ProgressivePdfSession; docHandle: number; contentDisposition?: string }
    | { ok: false; fallbackBytes: Uint8Array; contentDisposition?: string }
  > {
    const chunkSize = Math.max(4096, Math.floor(params.chunkSize ?? 256 * 1024));
    const loader = new ProgressivePdfLoader({
      url: params.url,
      chunkSize,
      maxDocumentBytes: params.maxDocumentBytes,
      headers: params.headers,
      credentials: params.credentials,
      fetchImpl: params.fetchImpl,
    });
    const disposition = () => loader.getResponseMeta().contentDisposition ?? undefined;
    const fallback = async () => ({
      ok: false as const,
      fallbackBytes: await loader.materializeAll(),
      contentDisposition: disposition(),
    });
    let session: ProgressivePdfSession | undefined;
    let opened = false;
    try {
      const initState = await loader.init();
      if (!initState.rangeSupported || initState.totalBytes <= 0) {
        return await fallback();
      }
      const avail = createPdfiumAvailSession(pdfium, {
        fileLength: initState.totalBytes,
        isRangeAvailable: (off, sz) => loader.isRangeAvailable(off, sz),
        readCachedSlice: (off, sz) => loader.readCachedSlice(off, sz),
      });
      if (!avail) {
        return await fallback();
      }
      session = new ProgressivePdfSession(loader, avail, initState.totalBytes, chunkSize);
      const ready = await session.fetchUntilReady(
        () => !loader.getState().fallbackToFullGet && avail.checkDocAvail(),
      );
      if (ready === true && !loader.getState().fallbackToFullGet) {
        const docHandle = session.getDocument(pdfium, params.password);
        if (docHandle && session.namesUserUnit()) {
          // PDFium ignores /UserUnit and only the whole file says the page sizes (#3476).
          pdfium._FPDF_CloseDocument(docHandle);
          return await fallback();
        }
        if (docHandle) {
          loader.pinVersion();
          opened = true;
          return { ok: true, session, docHandle, contentDisposition: disposition() };
        }
      }
      return await fallback();
    } finally {
      // Only an opened document takes ownership of the availability callbacks.
      if (!opened) {
        if (session) session.destroy();
        else loader.clear();
      }
    }
  }

  /** Whether the data already fetched shows a `/UserUnit`, in an object stream or not. */
  private namesUserUnit(): boolean {
    for (let at = 0; at < this.totalBytes; at += this.chunkSize) {
      const length = Math.min(this.chunkSize, this.totalBytes - at);
      if (
        this.loader.isRangeAvailable(at, length) &&
        mayHaveUserUnit(this.loader.readCachedSlice(at, length) ?? new Uint8Array())
      )
        return true;
    }
    return false;
  }

  private getDocument(pdfium: PdfiumModule, password?: string): number {
    try {
      return withWasmBuffers(pdfium, ({ utf8 }) =>
        this.avail.getDocument(password ? utf8(password, "avail pwd") : 0),
      );
    } catch (cause) {
      if (cause instanceof VellumError) throw cause;
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Could not open the progressive PDF.", {
        cause,
      });
    }
  }

  private planRead(seen: Set<string>, merged: ByteRangeSegment[]) {
    const large = this.totalBytes > DEFAULT_MAX_CACHED_CHUNKS * this.chunkSize;
    // A single oversized request evicts its own first chunks before PDFium can read it.
    if (large && exceedsCache(merged, this.chunkSize)) return "reload";
    for (const seg of merged) {
      const key = `${seg.start}:${seg.end}`;
      if (seen.has(key)) return large ? "reload" : "fill";
      seen.add(key);
    }
    return "ranges";
  }

  private async fetchRanges(ranges: ByteRangeSegment[]) {
    const fetched = await Promise.all(
      ranges.map(async ({ start, end }) => {
        if (this.destroyed) return false;
        return (await this.loader.fetchRange(start, end - start)).byteLength > 0;
      }),
    );
    return fetched.some(Boolean);
  }

  private async fetchUntilReady(checkReady: () => boolean): Promise<boolean | "reload"> {
    const seen = new Set<string>();
    for (let round = 0; round < MAX_AVAIL_ROUNDS && !this.destroyed; round++) {
      if (checkReady()) return true;
      const raw = this.avail.drainRequestedSegments();
      const merged = coalesceRequestedSegments(raw, this.totalBytes, this.chunkSize);
      if (merged.length === 0) return false;
      switch (this.planRead(seen, merged)) {
        case "reload":
          return "reload";
        case "fill":
          await this.loader.materializeAll();
          return !this.destroyed && checkReady();
      }
      const fetchedAny = await this.fetchRanges(merged);
      if (this.destroyed) return false;
      if (this.loader.getState().fallbackToFullGet) return checkReady();
      if (!fetchedAny) return false;
    }
    if (this.destroyed) return false;
    return (
      checkReady() || (this.totalBytes > DEFAULT_MAX_CACHED_CHUNKS * this.chunkSize && "reload")
    );
  }

  async ensurePageAvail(pageIndex: number): Promise<boolean> {
    return (await this.pageAvailability(pageIndex)) === true && !this.destroyed;
  }

  /** @internal A cache miss affects this request only. Other pages can still be read. */
  async pageAvailability(pageIndex: number): Promise<boolean | "reload"> {
    if (this.destroyed) return false;
    try {
      const ready = await this.fetchUntilReady(() => this.avail.checkPageAvail(pageIndex));
      return !this.destroyed && ready;
    } catch (error) {
      if (this.destroyed) return false;
      throw error;
    }
  }

  private assertActive(): void {
    if (this.destroyed) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "Progressive PDF session was closed.");
    }
  }

  async materializeFullBytes(): Promise<Uint8Array> {
    this.assertActive();
    try {
      return await this.loader.materializeAll();
    } finally {
      // A cleared loader may reject or complete with stale bytes.
      this.assertActive();
    }
  }

  getStats(): ProgressivePdfStats {
    if (this.destroyed) {
      return {
        active: false,
        linearized: false,
        totalBytes: 0,
        loadedBytes: 0,
        requestCount: this.requestsAtClose,
        rangeSupported: false,
        fallbackToFullGet: false,
        firstPageReady: false,
      };
    }
    const ls = this.loader.getState();
    const rs = this.loader.getStats();
    return {
      active: true,
      linearized: ls.linearized || this.avail.isLinearized(),
      totalBytes: ls.totalBytes,
      loadedBytes: ls.loadedBytes,
      requestCount: rs.requestCount,
      rangeSupported: ls.rangeSupported,
      fallbackToFullGet: ls.fallbackToFullGet,
      firstPageReady: ls.firstPageReady,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.requestsAtClose = this.loader.getStats().requestCount;
    this.destroyed = true;
    try {
      this.avail.destroy();
    } finally {
      this.loader.clear();
    }
  }
}
