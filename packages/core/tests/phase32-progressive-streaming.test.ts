import { describe, expect, it, vi } from "vitest";
import {
  coalesceRequestedSegments,
  ProgressivePdfSession,
} from "../src/worker/pdfium-progressive.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function makeMockPdfium(opts: {
  linear?: boolean;
  docAvailRounds?: number;
  pageAvailRounds?: number;
}) {
  const heap = new Uint8Array(64 * 1024);
  const fns: Array<(...args: number[]) => number> = [];
  let nextPtr = 1024;
  let docChecks = 0;
  let pageChecks = 0;
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI mock symbols
  const pdfium = {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    _malloc: (n: number) => {
      const p = nextPtr;
      nextPtr += (n + 7) & ~7;
      return p;
    },
    _free: () => {},
    addFunction: (fn: (...args: number[]) => number) => {
      fns.push(fn);
      return fns.length;
    },
    removeFunction: () => {},
    _FPDFAvail_Create: vi.fn((_fa: number, _facc: number) => 55),
    _FPDFAvail_Destroy: vi.fn(),
    _FPDFAvail_IsLinearized: vi.fn(() => (opts.linear === false ? 0 : 1)),
    _FPDFAvail_IsDocAvail: vi.fn((_h: number, hintsPtr: number) => {
      docChecks += 1;
      const addSeg = fns[new Int32Array(heap.buffer)[(hintsPtr + 4) >> 2] - 1];
      if (docChecks <= (opts.docAvailRounds ?? 1)) {
        addSeg?.(hintsPtr, 8000, 1024);
        return 0;
      }
      return 1;
    }),
    _FPDFAvail_IsPageAvail: vi.fn((_h: number, _p: number, hintsPtr: number) => {
      pageChecks += 1;
      const addSeg = fns[new Int32Array(heap.buffer)[(hintsPtr + 4) >> 2] - 1];
      if (pageChecks <= (opts.pageAvailRounds ?? 1)) {
        addSeg?.(hintsPtr, 16000, 2048);
        return 0;
      }
      return 1;
    }),
    _FPDFAvail_GetDocument: vi.fn(() => 99),
    _FPDFAvail_GetFirstPageNum: vi.fn(() => 0),
  };
  return pdfium as unknown as PdfiumModule & { _FPDFAvail_Destroy: ReturnType<typeof vi.fn> };
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI mock symbols
}

function makeRangeFetch(data: Uint8Array, rangeSupported = true) {
  const requests: string[] = [];
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const range = headers.get("Range");
    requests.push(`${method} ${range ?? "full"}`);
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-length": String(data.byteLength),
          "content-type": "application/pdf",
          ...(rangeSupported ? { "accept-ranges": "bytes", etag: '"A"' } : {}),
        },
      });
    }
    if (rangeSupported && range) {
      const m = /bytes=(\d+)-(\d+)/.exec(range);
      const start = Number(m?.[1] ?? 0);
      const end = Math.min(data.byteLength - 1, Number(m?.[2] ?? data.byteLength - 1));
      const slice = data.subarray(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          "content-type": "application/pdf",
          "content-range": `bytes ${start}-${end}/${data.byteLength}`,
          "content-length": String(slice.byteLength),
          etag: '"A"',
        },
      });
    }
    return new Response(data, {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-length": String(data.byteLength),
        ...(rangeSupported ? { etag: '"A"' } : {}),
      },
    });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

describe("Phase 32.2 — HTTP Range + PDFium FPDFAvail progressive streaming", () => {
  it("coalesces overlapping and chunk-aligned byte range hints", () => {
    const merged = coalesceRequestedSegments(
      [
        { start: 100, end: 500 },
        { start: 400, end: 900 },
        { start: 5000, end: 6000 },
      ],
      10_000,
      1024,
    );
    expect(merged).toEqual([
      { start: 0, end: 1024 },
      { start: 4096, end: 6144 },
    ]);
  });

  it("opens progressively over HTTP 206, fetches only needed segments, and supports ensurePageAvail", async () => {
    const pdf = new Uint8Array(24_000);
    pdf.set(new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Linearized 1 >>\n"), 0);
    const { fetchImpl, requests } = makeRangeFetch(pdf, true);
    const pdfium = makeMockPdfium({ linear: true, docAvailRounds: 1, pageAvailRounds: 1 });

    const opened = await ProgressivePdfSession.open(pdfium, {
      url: "https://example.test/sample.pdf",
      fileName: "sample.pdf",
      chunkSize: 4096,
      fetchImpl,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.docHandle).toBe(99);
    const statsBeforePage = opened.session.getStats();
    expect(statsBeforePage.linearized).toBe(true);
    expect(statsBeforePage.loadedBytes).toBeLessThan(statsBeforePage.totalBytes);
    expect(requests.some((r) => r.startsWith("GET bytes="))).toBe(true);

    const ready = await opened.session.ensurePageAvail(2);
    expect(ready).toBe(true);
    expect(opened.session.getStats().loadedBytes).toBeGreaterThan(statsBeforePage.loadedBytes);

    opened.session.destroy();
    expect(pdfium._FPDFAvail_Destroy).toHaveBeenCalledTimes(1);
  });

  it("falls back cleanly to full bytes when server does not support HTTP Range", async () => {
    const pdf = new Uint8Array(5000);
    pdf.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
    const { fetchImpl } = makeRangeFetch(pdf, false);
    const pdfium = makeMockPdfium({ linear: false });

    const opened = await ProgressivePdfSession.open(pdfium, {
      url: "https://example.test/plain.pdf",
      fileName: "plain.pdf",
      chunkSize: 4096,
      fetchImpl,
    });
    expect(opened.ok).toBe(false);
    if (!opened.ok) {
      expect(opened.fallbackBytes?.byteLength).toBe(5000);
    }
  });
});
