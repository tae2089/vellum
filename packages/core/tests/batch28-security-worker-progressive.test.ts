import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { isOpenedWithOwnerPassword } from "../src/pdf-encryption-inspect.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { ProgressivePdfLoader } from "../src/progressive-pdf-loader.js";
import { RangeChunkReader } from "../src/range-chunk-reader.js";
import { handlePdfWorkerOffloadOp } from "../src/worker/pdf-worker-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { hasTransparentOrMaskImage } from "../src/worker/pdfium-redaction-smask.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

function buildMinimalPdf(): Uint8Array {
  const header = "%PDF-1.4\n";
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>`,
    `<< /Length 2 >>\nstream\n()\nendstream`,
  ];
  const parts = [header];
  const offsets = [0];
  let cursor = header.length;
  objs.forEach((b, i) => {
    offsets[i + 1] = cursor;
    const chunk = `${i + 1} 0 obj\n${b}\nendobj\n`;
    parts.push(chunk);
    cursor += chunk.length;
  });
  const xrefOff = cursor;
  parts.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objs.length; i++) {
    parts.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`);
  return encodeRawLatin1(parts.join(""));
}

describe("Batch 28 — Security, redaction, worker races & progressive loader (#682,#685,#692,#693,#661,#662,#664,#665,#666)", () => {
  const origFetch = globalThis.fetch;
  const origImageData = globalThis.ImageData;

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.ImageData = origImageData;
    vi.restoreAllMocks();
  });

  it("#682 distinguishes user vs owner password across RC4-128, AES-128, and AES-256", () => {
    const base = buildMinimalPdf();
    for (const algorithm of ["rc4-128", "aes-128", "aes-256"] as const) {
      const enc = encryptPdfBytes(base, {
        userPassword: "user-pw",
        ownerPassword: "owner-pw",
        algorithm,
      });
      expect(isOpenedWithOwnerPassword(enc.bytes, "user-pw"), algorithm).toBe(false);
      expect(isOpenedWithOwnerPassword(enc.bytes, "owner-pw"), algorithm).toBe(true);
    }
  });

  it("#685 skips redaction scrub on read-only compliance check for encrypted PDFs", () => {
    const enc = encryptPdfBytes(buildMinimalPdf(), { userPassword: "pw" }).bytes;
    const posted: Array<Record<string, unknown>> = [];
    const runtime = {
      getCore: () => null,
      readDocBytes: () => enc,
      requireDoc: () => ({
        // biome-ignore lint/style/useNamingConvention: Mock PDFium C ABI symbol
        pdfium: { _FPDF_SaveAsCopy: undefined } as unknown as PdfiumModule,
        docHandle: 1,
        pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
      }),
      getPassword: () => "pw",
    };
    const handled = handlePdfWorkerOffloadOp(
      runtime as never,
      { id: 1, type: "validateCompliance" } as never,
      (m) => posted.push(m as unknown as Record<string, unknown>),
      new Set(["secret"]),
    );
    expect(handled).toBe(true);
    expect(posted[0]?.type).toBe("validateCompliance");
  });

  it("#692 keeps large page background and table-border paths when redacting a small region", () => {
    const buf = new ArrayBuffer(128);
    const f32 = new Float32Array(buf);
    const f64 = new Float64Array(buf);
    const removeObj = vi.fn(() => 1);
    // obj 10 is full-page background path (0,0,595,842); obj 11 is small path inside box
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const pdfium = {
      HEAPF32: f32,
      HEAPF64: f64,
      _malloc: () => 8,
      _free: () => {},
      _FPDF_LoadPage: () => 1,
      _FPDF_ClosePage: () => {},
      _FPDFPage_CountObjects: () => 2,
      _FPDFPage_GetObject: (_p: number, i: number) => (i === 0 ? 10 : 11),
      _FPDFPageObj_GetType: () => 2, // FPDF_PAGEOBJ_PATH
      _FPDFPageObj_GetBounds: (obj: number, l: number, b: number, r: number, t: number) => {
        if (obj === 10) {
          f32[l >> 2] = 0;
          f32[b >> 2] = 0;
          f32[r >> 2] = 595;
          f32[t >> 2] = 842;
        } else {
          f32[l >> 2] = 100;
          f32[b >> 2] = 700;
          f32[r >> 2] = 140;
          f32[t >> 2] = 720;
        }
        return 1;
      },
      _FPDFPath_CountSegments: () => 5,
      _FPDFPage_RemoveObject: removeObj,
      _FPDFPageObj_Destroy: () => {},
      _FPDFPageObj_CreateNewRect: () => 99,
      _FPDFPageObj_SetFillColor: () => {},
      _FPDFPath_SetDrawMode: () => {},
      _FPDFPage_InsertObject: () => {},
      _FPDFPage_GenerateContent: () => 1,
      _FPDFText_LoadPage: () => 0,
      _FPDFText_ClosePage: () => {},
      _FPDFPage_GetAnnotCount: () => 0,
      _FPDFPage_GetAnnot: () => 0,
      _FPDFAnnot_GetRect: () => 0,
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    applyPdfRedactions(
      pdfium,
      1,
      [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
      [{ pageIndex: 0, rect: { x: 0.15, y: 0.12, width: 0.12, height: 0.05 } }],
    );
    expect(removeObj).not.toHaveBeenCalledWith(1, 10);
    expect(removeObj).toHaveBeenCalledWith(1, 11);
  });

  it("#693 detects SMask alpha via _FPDFImageObj_GetRenderedBitmap even when HasTransparency returns 0", () => {
    const buf = new ArrayBuffer(128);
    const heapU8 = new Uint8Array(buf);
    // 2x2 BGRA rendered bitmap at non-zero WASM heap offset 16 with transparent pixel at (1,0)
    heapU8.set([0, 255, 0, 255, 0, 255, 0, 0, 0, 255, 0, 255, 0, 255, 0, 255], 16);
    const destroy = vi.fn();
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const pdfium = {
      HEAPU8: heapU8,
      HEAP32: new Int32Array(buf),
      _malloc: () => 64,
      _free: () => {},
      _FPDFPageObj_HasTransparency: () => 0,
      _FPDFImageObj_GetRenderedBitmap: () => 55,
      _FPDFBitmap_GetWidth: () => 2,
      _FPDFBitmap_GetHeight: () => 2,
      _FPDFBitmap_GetStride: () => 8,
      _FPDFBitmap_GetBuffer: () => 16,
      _FPDFBitmap_GetFormat: () => 4,
      _FPDFBitmap_Destroy: destroy,
    } as never;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    expect(hasTransparentOrMaskImage(pdfium, 1, 1, 1, 3, 2, 2, 6, 32)).toBe(true);
    expect(destroy).toHaveBeenCalledWith(55);
  });

  it("#661/#662 waits for in-flight load before rendering tiles and aborts stale queued renders across open()", async () => {
    globalThis.ImageData = class FakeImageData {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    } as unknown as typeof ImageData;

    let resolveOpen!: (doc: {
      title: string;
      mimeType: string;
      pageCount: number;
      pages: Array<{ pageIndex: number; width: number; height: number; rotation: 0 }>;
      outline: [];
    }) => void;
    const events: string[] = [];
    const adapter = new PdfWasmDocumentAdapter();
    Object.assign(adapter, {
      loaded: true,
      pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
      workerClient: {
        init: vi.fn(async () => undefined),
        open: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveOpen = resolve;
            }),
        ),
        renderTile: vi.fn(async (req: { tileWidth: number; tileHeight: number }) => {
          events.push("renderTile");
          return { pixels: new Uint8ClampedArray(req.tileWidth * req.tileHeight * 4) };
        }),
      },
    });
    const canvas = {
      width: 300,
      height: 150,
      style: { width: "", height: "" },
      getContext: () => ({ putImageData: vi.fn() }),
    } as unknown as HTMLCanvasElement;

    const loadP = adapter.load(
      {
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        fileName: "B.pdf",
        mimeType: "application/pdf",
      },
      { assetsPath: "/vellum-assets" },
    );
    const tileP = adapter.renderPageTiles(
      0,
      canvas,
      { scrollLeft: 0, scrollTop: 0, width: 256, height: 256 },
      { scale: 3, overscan: 0 },
    );
    await Promise.resolve();
    expect(events).toEqual([]); // Must wait for B load!

    resolveOpen({
      title: "B",
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
      outline: [],
    });
    await Promise.all([loadP, tileP]);
    expect(events).toEqual(["renderTile"]);

    // #662: queued render aborted when open() increments docEpoch
    const client = new PdfWorkerClient();
    const sendMock = vi.fn(
      () => new Promise<{ id: number; ok: true; type: "render"; pixels: ArrayBuffer }>(() => {}),
    );
    Object.assign(client, { send: sendMock });
    const pendingRender = client.render(0, 100, 100, 0);
    // Cancel pending via open() epoch bump
    Object.assign(client, {
      send: vi.fn(async () => ({
        id: 2,
        ok: true,
        type: "open",
        document: { title: "B", mimeType: "application/pdf", pageCount: 1, pages: [], outline: [] },
      })),
    });
    await client.open(new Uint8Array([1]), "B.pdf");
    await expect(pendingRender).rejects.toThrow();
  });

  it("#664 ignores late chunk responses after clear() so stale bytes never overwrite new doc", async () => {
    let resolveStale!: (res: Response) => void;
    let call = 0;
    const reader = new RangeChunkReader({
      url: "https://example.test/doc.pdf",
      chunkSize: 1024,
      fetchImpl: async (_url, init) => {
        if (init?.method === "HEAD") {
          const etag = call === 0 ? '"A"' : '"B"';
          return new Response(null, {
            headers: { "accept-ranges": "bytes", "content-length": "2048", etag },
          });
        }
        call += 1;
        if (call === 1) {
          return new Response(new Uint8Array(1024).fill(65), {
            status: 206,
            headers: { "content-range": "bytes 0-1023/2048", etag: '"A"' },
          });
        }
        if (call === 2) {
          return new Promise<Response>((resolve) => {
            resolveStale = resolve;
          });
        }
        const range = new Headers(init?.headers).get("range")?.slice(6);
        return new Response(new Uint8Array(1024).fill(66), {
          status: 206,
          headers: { "content-range": `bytes ${range}/2048`, etag: '"B"' },
        });
      },
    });
    await reader.init();
    const staleP = reader.readSlice(1024, 1024);
    await Promise.resolve();
    reader.clear();
    await reader.init();
    const freshB = await reader.readSlice(1024, 1024);
    resolveStale(
      new Response(new Uint8Array(1024).fill(65), {
        status: 206,
        headers: { "content-range": "bytes 1024-2047/2048", etag: '"A"' },
      }),
    );
    await expect(staleP).rejects.toThrow();
    const recheck = await reader.readSlice(1024, 1024);
    expect(freshB[0]).toBe(66);
    expect(recheck[0]).toBe(66);
  });

  it("#665 reflects evicted LRU chunks accurately in isRangeAvailable()", async () => {
    let fail = false;
    const loader = new ProgressivePdfLoader({
      url: "https://example.test/lru.pdf",
      chunkSize: 1024,
      maxCachedChunks: 2,
      fetchImpl: async (_url, init) => {
        if (fail) return new Response(null, { status: 503 });
        if (init?.method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "accept-ranges": "bytes", "content-length": "3072", etag: '"A"' },
          });
        }
        const range = new Headers(init?.headers).get("range") ?? "";
        return new Response(new Uint8Array(1024).fill(65), {
          status: 206,
          headers: { "content-range": `bytes ${range.slice(6)}/3072`, etag: '"A"' },
        });
      },
    });
    await loader.init();
    await loader.fetchRange(1024, 1024);
    await loader.fetchRange(2048, 1024);
    // Chunk 0 (bytes 0..1024) was evicted because maxCachedChunks=2
    expect(loader.isRangeAvailable(0, 1024)).toBe(false);
    expect(loader.isRangeAvailable(1024, 1024)).toBe(true);
    expect(loader.isRangeAvailable(2048, 1024)).toBe(true);
    fail = true;
    await expect(loader.fetchRange(0, 1024)).rejects.toThrow();
  });

  it("#666 rejects mixed-ETag 206 responses and falls back cleanly in document-loader", async () => {
    const reader = new RangeChunkReader({
      url: "https://example.test/etag.pdf",
      chunkSize: 1024,
      fetchImpl: async (_url, init) => {
        if (init?.method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "accept-ranges": "bytes", "content-length": "2048", etag: '"A"' },
          });
        }
        const range = new Headers(init?.headers).get("range") ?? "";
        const isFirst = range === "bytes=0-1023";
        return new Response(new Uint8Array(1024).fill(isFirst ? 65 : 66), {
          status: 206,
          headers: {
            "content-range": `bytes ${range.slice(6)}/2048`,
            etag: isFirst ? '"A"' : '"B"',
          },
        });
      },
    });
    await reader.init();
    await expect(reader.readSlice(1024, 1024)).rejects.toThrow(/ETag/);

    // Full document-loader fallback returns coherent version B on ETag mismatch
    globalThis.fetch = vi.fn(async (_url, init) => {
      const method = init?.method ?? "GET";
      const range = new Headers(init?.headers).get("range");
      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "accept-ranges": "bytes", "content-length": "2048", etag: '"A"' },
        });
      }
      if (range === "bytes=0-1023") {
        return new Response(new Uint8Array(1024).fill(65), {
          status: 206,
          headers: { "content-range": "bytes 0-1023/2048", etag: '"A"' },
        });
      }
      if (range) {
        return new Response(new Uint8Array(1024).fill(66), {
          status: 206,
          headers: { "content-range": "bytes 1024-2047/2048", etag: '"B"' },
        });
      }
      return new Response(new Uint8Array(2048).fill(66), {
        status: 200,
        headers: { "content-length": "2048", etag: '"B"' },
      });
    });
    const doc = await resolveDocumentSource("https://example.test/etag.pdf", {
      rangeChunkSize: 1024,
      rangeConcurrency: 1,
    });
    expect(doc.bytes.every((b) => b === 66)).toBe(true);
  });
});
