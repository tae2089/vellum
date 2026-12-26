// biome-ignore-start lint/style/useNamingConvention: Mock PDFium & Rust WASM C ABI symbols
import { afterEach, describe, expect, it, vi } from "vitest";
import { bucketXlsxCellsByPage } from "../src/adapters/xlsx/xlsx-cols.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { resolveDocumentSourceWithProgressive } from "../src/engine-progressive.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { resetSwizzleScratch, swizzleBgraToRgba } from "../src/worker/bgra-swizzle.js";
import { extractPageFormFields } from "../src/worker/pdfium-forms.js";
import { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import { readTextPageBulkString } from "../src/worker/pdfium-search.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { searchWithRustIndex } from "../src/worker/search-index-bridge.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";
import { prepareTransferableBytes } from "../src/worker/worker-client-queue.js";

function makeMinimalPdf(): Uint8Array {
  const parts = [
    "%PDF-1.4\n",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n",
    "xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n",
    "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n183\n%%EOF\n",
  ];
  return new TextEncoder().encode(parts.join(""));
}

function makeFakePdfium(options?: { pageCount?: number; rotation?: number }) {
  const mem = new Uint8Array(64 * 1024);
  const f64 = new Float64Array(mem.buffer);
  const i32 = new Int32Array(mem.buffer);
  const f32 = new Float32Array(mem.buffer);
  let nextPtr = 64;
  const pageCount = options?.pageCount ?? 3;
  const rotation = options?.rotation ?? 1; // 90 deg

  const loadPageCalls: number[] = [];
  const initFormCalls: number[] = [];
  const exitFormCalls: number[] = [];

  const pdfium = {
    HEAPU8: mem,
    HEAP32: i32,
    HEAPF32: f32,
    HEAPF64: f64,
    _malloc: vi.fn((size: number) => {
      const aligned = (nextPtr + 7) & ~7;
      nextPtr = aligned + size;
      return aligned;
    }),
    _free: vi.fn(),
    _FPDF_LoadMemDocument: vi.fn(() => 101),
    _FPDF_CloseDocument: vi.fn(),
    _FPDF_GetLastError: vi.fn(() => 0),
    _FPDF_GetPageCount: vi.fn(() => pageCount),
    _FPDF_GetPageSizeByIndex: vi.fn((_doc: number, _i: number, wPtr: number, hPtr: number) => {
      f64[wPtr >> 3] = 595;
      f64[hPtr >> 3] = 842;
      return 1;
    }),
    _FPDF_LoadPage: vi.fn((_doc: number, i: number) => {
      loadPageCalls.push(i);
      return 200 + i;
    }),
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_GetRotation: vi.fn(() => rotation),
    _FPDFBookmark_GetFirstChild: vi.fn(() => 0),
    _FPDFBitmap_CreateEx: vi.fn(() => 301),
    _FPDFBitmap_FillRect: vi.fn(),
    _FPDFBitmap_Destroy: vi.fn(),
    _FPDF_RenderPageBitmap: vi.fn(),
    _FPDFDOC_InitFormFillEnvironment: vi.fn(() => {
      const handle = 400 + initFormCalls.length;
      initFormCalls.push(handle);
      return handle;
    }),
    _FPDFDOC_ExitFormFillEnvironment: vi.fn((h: number) => {
      exitFormCalls.push(h);
    }),
    _FORM_OnAfterLoadPage: vi.fn(),
    _FORM_OnBeforeClosePage: vi.fn(),
    _FPDFPage_GetAnnotCount: vi.fn(() => 0),
    _FPDFText_LoadPage: vi.fn((p: number) => p + 1000),
    _FPDFText_ClosePage: vi.fn(),
    _FPDFText_CountChars: vi.fn(() => 5),
    _FPDFText_GetUnicode: vi.fn((_tp: number, i: number) => "HELLO".charCodeAt(i)),
    _FPDFText_GetText: vi.fn((_tp: number, _start: number, count: number, ptr: number) => {
      const text = "한글ABC";
      for (let i = 0; i < Math.min(count, text.length); i++) {
        const code = text.charCodeAt(i);
        mem[ptr + i * 2] = code & 0xff;
        mem[ptr + i * 2 + 1] = (code >> 8) & 0xff;
      }
      mem[ptr + text.length * 2] = 0;
      mem[ptr + text.length * 2 + 1] = 0;
      return text.length + 1;
    }),
    _FPDFText_CountRects: vi.fn(() => 1),
    _FPDFText_GetRect: vi.fn(
      (_tp: number, _idx: number, l: number, t: number, r: number, b: number) => {
        f64[l >> 3] = 10;
        f64[t >> 3] = 100;
        f64[r >> 3] = 60;
        f64[b >> 3] = 80;
        return 1;
      },
    ),
  } as unknown as PdfiumModule;

  return { pdfium, loadPageCalls, initFormCalls, exitFormCalls };
}

describe("Phase 31 Batch 21 — Core PDF Worker, Rendering & Streaming Perf", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetSwizzleScratch();
  });

  it("#384: skips per-page _FPDF_LoadPage during open and lazily loads rotation on first access", () => {
    const { pdfium, loadPageCalls, initFormCalls, exitFormCalls } = makeFakePdfium({
      pageCount: 5,
      rotation: 1,
    });
    const core = {
      _vellum_rs_store_create: vi.fn(() => 1),
      _vellum_rs_store_destroy: vi.fn(),
      _vellum_rs_index_create: vi.fn(() => 2),
      _vellum_rs_index_clear: vi.fn(),
      _vellum_rs_index_destroy: vi.fn(),
    } as unknown as VellumCoreModule;

    const rt = new PdfiumRuntime();
    (rt as unknown as { pdfium: PdfiumModule; core: VellumCoreModule }).pdfium = pdfium;
    (rt as unknown as { pdfium: PdfiumModule; core: VellumCoreModule }).core = core;

    const info = rt.open(makeMinimalPdf(), "lazy.pdf");
    expect(info.pageCount).toBe(5);
    expect(loadPageCalls).toEqual([]);
    expect(info.pages[2]?.rotation).toBe(0);

    rt.renderPage(2, 10, 10, 0);
    expect(loadPageCalls).toEqual([2]);
    expect(rt.requireDoc().pages[2]?.rotation).toBe(90);

    // #414: FormFillEnvironment reused across calls and destroyed on close()
    const fh1 = rt.getOrCreateFormHandle();
    const fh2 = rt.getOrCreateFormHandle();
    expect(fh1).toBe(fh2);
    expect(initFormCalls).toHaveLength(1);
    extractPageFormFields(pdfium, 101, 0, 595, 842, undefined, fh1);
    extractPageFormFields(pdfium, 101, 1, 595, 842, undefined, fh2);
    expect(initFormCalls).toHaveLength(1);

    rt.close();
    expect(exitFormCalls).toEqual([fh1]);
  });

  it("#384: encryptPdfBytes uses TextDecoder('latin1') and preserves valid PDF output", () => {
    const encrypted = encryptPdfBytes(makeMinimalPdf(), {
      userPassword: "pw",
      ownerPassword: "owner",
    });
    const header = new TextDecoder("latin1").decode(encrypted.bytes.subarray(0, 8));
    expect(header.startsWith("%PDF-")).toBe(true);
    expect(encrypted.encryptObjectNumber).toBeGreaterThan(0);
  });

  it("#386: swizzleBgraToRgba handles both aligned and unaligned byte offsets accurately", () => {
    const aligned = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 128]);
    const out1 = swizzleBgraToRgba(aligned, 2, 1);
    expect(Array.from(out1)).toEqual([30, 20, 10, 255, 60, 50, 40, 128]);

    const backing = new Uint8Array(10);
    backing.set(aligned, 1); // byteOffset = 1 (unaligned)
    const out2 = swizzleBgraToRgba(backing.subarray(1, 9), 2, 1);
    expect(Array.from(out2)).toEqual([30, 20, 10, 255, 60, 50, 40, 128]);
  });

  it("#385: PdfWorkerClient prioritizes high requests and aborts queued requests before dispatch", async () => {
    const dispatched: number[] = [];
    const resolvers = new Map<number, (val: unknown) => void>();

    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      postMessage = vi.fn((msg: { id: number; type: string; pageIndex?: number }) => {
        if (msg.pageIndex !== undefined) dispatched.push(msg.pageIndex);
        resolvers.set(msg.id, (val) => {
          this.onmessage?.({ data: val } as MessageEvent);
        });
      });
    }
    vi.stubGlobal("Worker", FakeWorker);

    const client = new PdfWorkerClient({ poolSize: 1 });
    const ac = new AbortController();

    const pInflight = client.render(1, 10, 10, 0, { priority: "low" });
    const pQueuedLow = client.render(4, 10, 10, 0, { priority: "low" });
    const pAborted = client.render(2, 10, 10, 0, { priority: "normal", signal: ac.signal });
    const pHigh = client.render(3, 10, 10, 0, { priority: "high" });
    ac.abort();

    await expect(pAborted).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatched).toEqual([1]);

    const mkOk = (id: number) => ({
      id,
      ok: true,
      type: "render",
      width: 10,
      height: 10,
      pixels: new ArrayBuffer(400),
    });
    resolvers.get(1)?.(mkOk(1));
    await pInflight;
    await new Promise((r) => setTimeout(r, 0));
    expect(dispatched).toEqual([1, 3]); // high jumped ahead of queued low

    resolvers.get(2)?.(mkOk(2));
    await pHigh;
    await new Promise((r) => setTimeout(r, 0));
    expect(dispatched).toEqual([1, 3, 4]); // aborted page 2 was never dispatched

    resolvers.get(3)?.(mkOk(3));
    await pQueuedLow;
    client.dispose();
  });

  it("#388: tryRangeDownload fetches chunks in parallel and supports zero-copy transferable ownership", async () => {
    const payload = new Uint8Array(40);
    for (let i = 0; i < payload.length; i++) payload[i] = i;

    let active = 0;
    let maxActive = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: {
              "Accept-Ranges": "bytes",
              "Content-Length": String(payload.length),
              "Content-Type": "application/pdf",
              etag: '"A"',
            },
          });
        }
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        const range = new Headers(init?.headers).get("Range") ?? "";
        const m = /bytes=(\d+)-(\d+)/.exec(range);
        const start = Number(m?.[1] ?? 0);
        const end = Number(m?.[2] ?? 0);
        return new Response(payload.subarray(start, end + 1), {
          status: 206,
          headers: { "Content-Range": `bytes ${start}-${end}/${payload.length}`, etag: '"A"' },
        });
      }),
    );

    const loaded = await resolveDocumentSource("https://example.com/parallel.pdf", {
      rangeChunkSize: 10,
      rangeConcurrency: 4,
    });
    expect(maxActive).toBeGreaterThan(1);
    expect(loaded.transferable).toBe(true);
    expect(Array.from(loaded.bytes)).toEqual(Array.from(payload));

    const progressive = await resolveDocumentSourceWithProgressive(
      "https://example.com/parallel.pdf",
      { enableProgressiveStreaming: true, rangeChunkSize: 10, rangeConcurrency: 4 },
    );
    expect(Array.from(progressive.bytes)).toEqual(Array.from(payload));

    const callerBuf = new Uint8Array([1, 2, 3, 4]);
    const copied = prepareTransferableBytes(callerBuf, false);
    expect(copied).not.toBe(callerBuf.buffer);
    const transferred = prepareTransferableBytes(callerBuf, true);
    expect(transferred).toBe(callerBuf.buffer);
  });

  it("#392: reads page text in bulk and groups Rust index hits by page to avoid duplicate page loads", async () => {
    const { pdfium, loadPageCalls } = makeFakePdfium({ pageCount: 2 });
    const bulk = readTextPageBulkString(pdfium, 1200);
    expect(bulk).toBe("한글ABC");
    expect(pdfium._FPDFText_GetText).toHaveBeenCalledTimes(1);

    const hits = [
      { pageIndex: 0, startChar: 0, charLen: 2, snippet: "hi" },
      { pageIndex: 0, startChar: 3, charLen: 2, snippet: "yo" },
      { pageIndex: 1, startChar: 1, charLen: 2, snippet: "ok" },
    ];
    const core = {
      _malloc: vi.fn(() => 100),
      _free: vi.fn(),
      HEAPU8: new Uint8Array(1024),
      _vellum_rs_index_search_json: vi.fn(() => 200),
      _vellum_rs_free_string: vi.fn(),
      UTF8ToString: vi.fn(() => JSON.stringify(hits)),
    } as unknown as VellumCoreModule;

    loadPageCalls.length = 0;
    const res = await searchWithRustIndex(
      pdfium,
      101,
      core,
      9,
      [
        { pageIndex: 0, width: 595, height: 842, rotation: 0 },
        { pageIndex: 1, width: 595, height: 842, rotation: 0 },
      ],
      new Set([0, 1]),
      () => undefined,
      "hi",
    );
    expect(res.matches).toHaveLength(3);
    expect(loadPageCalls).toEqual([0, 1]);
  });

  it("#414: bucketXlsxCellsByPage distributes cells in a single O(Cells) pass sorted by row/col", () => {
    const sheet: XlsxSheet = {
      name: "S1",
      rows: 1000,
      cols: 3,
      cells: new Map([
        ["405:1", { row: 405, col: 1, value: "b" }],
        ["405:0", { row: 405, col: 0, value: "a" }],
        ["2:0", { row: 2, col: 0, value: "top" }],
        ["0:2", { row: 0, col: 2, value: "r0c2" }],
      ]),
      colWidths: new Map(),
      merges: [],
    };
    const buckets = bucketXlsxCellsByPage(sheet, 400);
    expect(buckets.get(0)?.map((c) => c.value)).toEqual(["r0c2", "top"]);
    expect(buckets.get(1)?.map((c) => c.value)).toEqual(["a", "b"]);
    expect(buckets.get(2)).toBeUndefined();
  });
});
// biome-ignore-end lint/style/useNamingConvention: Mock PDFium & Rust WASM C ABI symbols
