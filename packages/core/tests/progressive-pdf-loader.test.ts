import { describe, expect, it, vi } from "vitest";
import {
  type ProgressiveAvailabilityState,
  ProgressivePdfLoader,
} from "../src/progressive-pdf-loader.js";
import { createPdfiumAvailSession } from "../src/worker/pdfium-avail.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function makeLinearizedPdfBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  const header = new TextEncoder().encode(
    "%PDF-1.7\n1 0 obj << /Linearized 1 /L 65536 >> endobj\n",
  );
  bytes.set(header, 0);
  return bytes;
}

describe("ProgressivePdfLoader & pdfium-avail", () => {
  it("does not return a zero-filled document after an incomplete range or a clear (#1590, #1591)", async () => {
    const full = makeLinearizedPdfBytes(4096);
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          headers: { "accept-ranges": "bytes", "content-length": String(full.length), etag: '"A"' },
        });
      }
      return new Response(full.slice(0, 1024), {
        status: 206,
        headers: { "content-range": "bytes 0-1023/4096", etag: '"A"' },
      });
    });
    const loader = new ProgressivePdfLoader({
      url: "https://example.test/ranges.pdf",
      chunkSize: 1024,
      fetchImpl,
    });
    await loader.init();
    const range = vi.spyOn(loader, "fetchRange");
    range.mockResolvedValueOnce(new Uint8Array(320));
    await expect(loader.materializeAll(1)).rejects.toMatchObject({ code: "FETCH_FAILED" });
    range.mockImplementationOnce(async () => {
      loader.clear();
      return full.slice(0, 1024);
    });
    await expect(loader.materializeAll(1)).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
    expect(range).toHaveBeenCalledTimes(2);
    expect(loader.getState().totalBytes).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps the original ranges on a short full response and can retry (#1591)", async () => {
    const full = makeLinearizedPdfBytes(4096);
    full[4095] = 93;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          headers: { "accept-ranges": "bytes", "content-length": String(full.length), etag: '"A"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(full.slice(0, 1024), {
          status: 206,
          headers: { "content-range": "bytes 0-1023/4096", etag: '"A"' },
        }),
      )
      .mockResolvedValueOnce(new Response(full.slice(0, 2048), { headers: { etag: '"A"' } }))
      .mockResolvedValueOnce(new Response(full, { headers: { etag: '"A"' } }));
    const loader = new ProgressivePdfLoader({
      url: "https://example.test/retry.pdf",
      chunkSize: 1024,
      fetchImpl,
    });
    await loader.init();
    await expect(loader.materializeAll(1)).rejects.toMatchObject({ code: "FETCH_FAILED" });
    expect(loader.getFullFallbackBytes()).toBeNull();
    expect(loader.getState()).toMatchObject({
      totalBytes: 4096,
      loadedBytes: 1024,
      rangeSupported: true,
    });
    await expect(loader.materializeAll(0)).resolves.toEqual(full);
  });

  it("loads linearized PDF progressively over HTTP 206 and coalesces available ranges", async () => {
    const full = makeLinearizedPdfBytes(8192);
    const states: ProgressiveAvailabilityState[] = [];
    let firstReadyBytes = 0;

    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "accept-ranges": "bytes",
            "content-length": String(full.byteLength),
            etag: '"A"',
          },
        });
      }
      const rangeHeader = new Headers(init?.headers).get("range") ?? "";
      const match = rangeHeader.match(/bytes=(\d+)-(\d+)/);
      const start = Number(match?.[1] ?? 0);
      const end = Number(match?.[2] ?? full.byteLength - 1);
      return new Response(full.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${full.byteLength}`, etag: '"A"' },
      });
    }) as typeof fetch;

    const loader = new ProgressivePdfLoader({
      url: "https://example.test/linearized.pdf",
      chunkSize: 2048,
      fetchImpl,
      onStateChange: (s) => states.push(s),
      onFirstChunkReady: (bytes) => {
        firstReadyBytes = bytes.byteLength;
      },
    });

    const initial = await loader.init();
    expect(initial.linearized).toBe(true);
    expect(initial.rangeSupported).toBe(true);
    expect(initial.fallbackToFullGet).toBe(false);
    expect(initial.firstPageReady).toBe(true);
    expect(firstReadyBytes).toBe(2048);
    expect(loader.isRangeAvailable(0, 1024)).toBe(true);
    expect(loader.isRangeAvailable(4096, 512)).toBe(false);

    const beforeReqs = loader.getStats().requestCount;
    await loader.fetchRange(2048, 2048);
    expect(loader.getState().availableRanges).toEqual([{ start: 0, end: 4096 }]);
    expect(loader.isRangeAvailable(1024, 2048)).toBe(true);
    expect(loader.getStats().requestCount).toBe(beforeReqs + 1);
    expect(states.length).toBeGreaterThanOrEqual(2);
  });

  it("falls back cleanly to full GET when Range requests return HTTP 200", async () => {
    const full = makeLinearizedPdfBytes(4096);
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "accept-ranges": "bytes",
            "content-length": String(full.byteLength),
            etag: '"A"',
          },
        });
      }
      return new Response(full, { status: 200, headers: { etag: '"A"' } });
    }) as typeof fetch;

    const loader = new ProgressivePdfLoader({
      url: "https://example.test/no-range.pdf",
      chunkSize: 1024,
      fetchImpl,
    });
    const state = await loader.init();
    expect(state.fallbackToFullGet).toBe(true);
    expect(state.rangeSupported).toBe(false);
    expect(loader.isRangeAvailable(0, 4096)).toBe(true);
  });

  it("binds FX_FILEAVAIL callbacks, queues missing segments, and frees pointers on destroy", () => {
    const heap = new Uint8Array(1024);
    const fns: Array<(...args: number[]) => number> = [];
    const freed: number[] = [];
    const removed: number[] = [];

    let allocCursor = 16;
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const mockPdfium = {
      HEAPU8: heap,
      HEAP32: new Int32Array(heap.buffer),
      _malloc: vi.fn((size: number) => {
        const ptr = allocCursor;
        allocCursor += size;
        return ptr;
      }),
      _free: vi.fn((ptr: number) => freed.push(ptr)),
      addFunction: vi.fn((fn: (...args: number[]) => number) => {
        fns.push(fn);
        return fns.length;
      }),
      removeFunction: vi.fn((ptr: number) => removed.push(ptr)),
      _FPDFAvail_Create: vi.fn(() => 77),
      _FPDFAvail_Destroy: vi.fn(),
      _FPDFAvail_IsDocAvail: vi.fn(() => {
        fns[2]?.(0, 2048, 512); // AddSegment hint
        return 0;
      }),
      _FPDFAvail_IsPageAvail: vi.fn(() => 1),
      _FPDFAvail_GetDocument: vi.fn(() => 99),
      _FPDFAvail_IsLinearized: vi.fn(() => 1),
      _FPDFAvail_GetFirstPageNum: vi.fn(() => 0),
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const session = createPdfiumAvailSession(mockPdfium, {
      fileLength: 8192,
      isRangeAvailable: (offset) => offset === 0,
      readCachedSlice: () => null,
    });
    expect(session).not.toBeNull();
    expect(session?.isLinearized()).toBe(true);
    expect(session?.checkDocAvail()).toBe(false);
    expect(session?.drainRequestedSegments()).toEqual([{ start: 2048, end: 2560 }]);
    expect(session?.checkPageAvail(0)).toBe(true);
    expect(session?.getDocument()).toBe(99);
    session?.destroy();
    expect(freed).toHaveLength(3);
    expect(removed).toHaveLength(3);
  });
});
