import { VellumError } from "../errors.js";
import { type ByteRangeSegment, ProgressivePdfLoader } from "../progressive-pdf-loader.js";
import { createPdfiumAvailSession, type PdfiumAvailSession } from "./pdfium-avail.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked } from "./wasm-memory.js";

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
  fileName: string;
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
    | { ok: true; session: ProgressivePdfSession; docHandle: number }
    | { ok: false; fallbackBytes: Uint8Array | null }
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
    let session: ProgressivePdfSession | undefined;
    let opened = false;
    try {
      const initState = await loader.init();
      if (!initState.rangeSupported || initState.totalBytes <= 0) {
        return { ok: false, fallbackBytes: loader.getFullFallbackBytes() };
      }
      const avail = createPdfiumAvailSession(pdfium, {
        fileLength: initState.totalBytes,
        isRangeAvailable: (off, sz) => loader.isRangeAvailable(off, sz),
        readCachedSlice: (off, sz) => loader.readCachedSlice(off, sz),
      });
      if (!avail) {
        return { ok: false, fallbackBytes: await loader.materializeAll() };
      }
      session = new ProgressivePdfSession(loader, avail, initState.totalBytes, chunkSize);
      const ready = await session.fetchUntilReady(() => avail.checkDocAvail());
      if (ready && !loader.getState().fallbackToFullGet) {
        const docHandle = session.getDocument(pdfium, params.password);
        if (docHandle) {
          opened = true;
          return { ok: true, session, docHandle };
        }
      }
      const fallbackBytes = loader.getFullFallbackBytes() ?? (await loader.materializeAll());
      return { ok: false, fallbackBytes };
    } finally {
      // Only an opened document takes ownership of the availability callbacks.
      if (!opened) {
        if (session) session.destroy();
        else loader.clear();
      }
    }
  }

  private getDocument(pdfium: PdfiumModule, password?: string): number {
    const pwdPtr = password ? allocUtf8Checked(pdfium, password, "avail pwd") : 0;
    try {
      return this.avail.getDocument(pwdPtr);
    } finally {
      if (pwdPtr) pdfium._free(pwdPtr);
    }
  }

  private static recordOrDetectThrash(
    seen: Set<string>,
    merged: readonly ByteRangeSegment[],
  ): boolean {
    for (const seg of merged) {
      const key = `${seg.start}:${seg.end}`;
      if (seen.has(key)) return true;
      seen.add(key);
    }
    return false;
  }

  private async fetchUntilReady(checkReady: () => boolean): Promise<boolean> {
    const requestedChunks = new Set<string>();
    for (let round = 0; round < MAX_AVAIL_ROUNDS && !this.destroyed; round++) {
      if (checkReady()) return true;
      const raw = this.avail.drainRequestedSegments();
      if (raw.length === 0) return false;
      const merged = coalesceRequestedSegments(raw, this.totalBytes, this.chunkSize);
      if (merged.length === 0) return false;
      // Detect cache thrashing on large linearized PDFs and fall back to a single full fetch (#875).
      if (ProgressivePdfSession.recordOrDetectThrash(requestedChunks, merged)) {
        await this.loader.materializeAll();
        return !this.destroyed && checkReady();
      }
      let fetchedAny = false;
      await Promise.all(
        merged.map(async (seg) => {
          if (this.destroyed) return;
          const slice = await this.loader.fetchRange(seg.start, seg.end - seg.start);
          if (slice.byteLength > 0) fetchedAny = true;
        }),
      );
      if (this.destroyed) return false;
      if (this.loader.getState().fallbackToFullGet) return checkReady();
      if (!fetchedAny) return false;
    }
    return !this.destroyed && checkReady();
  }

  async ensurePageAvail(pageIndex: number): Promise<boolean> {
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
