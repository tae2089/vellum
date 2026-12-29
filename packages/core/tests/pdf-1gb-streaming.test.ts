import { describe, expect, it, vi } from "vitest";
import { loadPdfWasmFromSource } from "../src/adapters/pdf-wasm-tiles.js";
import { createBlobRandomAccessSource } from "../src/random-access-source.js";
import { BlobChunkLoader, DEFAULT_BLOB_AVAIL_CHUNK_SIZE } from "../src/worker/pdf-blob-avail.js";
import { WorkerProgressiveController } from "../src/worker/pdf-worker-progressive.js";
import { createPdfiumAvailSession } from "../src/worker/pdfium-avail.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import type { PdfWorkerClient } from "../src/worker/worker-client.js";

const VIRTUAL_1_2_GB = 1_288_490_188;

function makeSparseBlob(size: number, pageData = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])) {
  const slice = vi.fn((start?: number, end?: number) => {
    const s = Math.max(0, start ?? 0);
    const e = Math.min(size, end ?? size);
    const out = new Uint8Array(e - s);
    if (s < pageData.byteLength) {
      out.set(pageData.subarray(s, Math.min(pageData.byteLength, e)), 0);
    }
    return new Blob([out], { type: "application/pdf" });
  });
  const blob = Object.create(Blob.prototype) as Blob;
  Object.defineProperties(blob, {
    size: { value: size, configurable: true },
    type: { value: "application/pdf", configurable: true },
    slice: { value: slice, configurable: true },
    arrayBuffer: {
      value: () => {
        throw new Error("Full Blob.arrayBuffer() must not be called for 1.2 GB PDF streaming");
      },
      configurable: true,
    },
  });
  return { blob, slice };
}

describe("1 GB+ PDF streaming (#3981)", () => {
  it("streams sparse 1.2 GB Blob chunks with bounded LRU cache and releases references on clear()", async () => {
    const { blob, slice } = makeSparseBlob(VIRTUAL_1_2_GB);
    const loader = new BlobChunkLoader(blob, DEFAULT_BLOB_AVAIL_CHUNK_SIZE, 8);
    const init = await loader.init();
    expect(init.totalBytes).toBe(VIRTUAL_1_2_GB);
    expect(init.rangeSupported).toBe(true);
    expect(slice).toHaveBeenCalledTimes(1);

    // Jump across 20 distant pages (~1 GB apart); cache stays bounded at 8 chunks (4 MiB).
    for (let i = 1; i <= 20; i++) {
      const offset = Math.floor((VIRTUAL_1_2_GB / 22) * i);
      const data = await loader.fetchRange(offset, 4096);
      expect(data.byteLength).toBe(4096);
      expect(loader.cachedChunkCount).toBeLessThanOrEqual(8);
    }
    expect(loader.cachedByteCount).toBeLessThanOrEqual(8 * DEFAULT_BLOB_AVAIL_CHUNK_SIZE);

    loader.clear();
    expect(loader.cachedChunkCount).toBe(0);
    expect(loader.getState().totalBytes).toBe(VIRTUAL_1_2_GB);
    await expect(loader.fetchRange(0, 16)).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
  });

  it("writes unsigned 32-bit file lengths (2 GiB+) into FPDF_FILEACCESS HEAPU32", () => {
    const TWO_POINT_FIVE_GB = 2_684_354_560;
    const buf = new ArrayBuffer(256);
    const callbacks: Array<(...args: number[]) => number> = [];
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const pdfium = {
      HEAPU8: new Uint8Array(buf),
      HEAP32: new Int32Array(buf),
      HEAPU32: new Uint32Array(buf),
      _malloc: (() => {
        let next = 16;
        return (n: number) => {
          const ptr = next;
          next += (n + 7) & ~7;
          return ptr;
        };
      })(),
      _free: vi.fn(),
      addFunction: (fn: (...args: number[]) => number) => {
        callbacks.push(fn);
        return callbacks.length;
      },
      removeFunction: vi.fn(),
      _FPDFAvail_Create: () => 42,
      _FPDFAvail_Destroy: vi.fn(),
      _FPDFAvail_IsDocAvail: () => 1,
      _FPDFAvail_IsPageAvail: () => 1,
      _FPDFAvail_GetDocument: () => 1,
      _FPDFAvail_IsLinearized: () => 1,
      _FPDFAvail_GetFirstPageNum: () => 0,
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const avail = createPdfiumAvailSession(pdfium, {
      fileLength: TWO_POINT_FIVE_GB,
      isRangeAvailable: (off) => off === TWO_POINT_FIVE_GB - 16,
      readCachedSlice: () => null,
    });
    expect(avail).not.toBeNull();
    // FPDF_FILEACCESS is the second allocation (offset 24).
    // biome-ignore lint/style/useNamingConvention: External Emscripten heap view
    expect((pdfium as unknown as { HEAPU32: Uint32Array }).HEAPU32[24 >>> 2]).toBe(
      TWO_POINT_FIVE_GB,
    );
    expect(callbacks[0]?.(0, (TWO_POINT_FIVE_GB - 16) | 0, 16)).toBe(1);
    avail?.destroy();
  });

  it("blocks full-document mutations on oversized streaming sessions with STREAMING_MEMORY_LIMIT_EXCEEDED", async () => {
    const controller = new WorkerProgressiveController();
    const fakeSession = {
      getStats: () => ({
        active: true,
        linearized: true,
        totalBytes: VIRTUAL_1_2_GB,
        loadedBytes: 512 * 1024,
        requestCount: 1,
        rangeSupported: true,
        fallbackToFullGet: false,
        firstPageReady: true,
      }),
      materializeFullBytes: vi.fn(async () => new Uint8Array(0)),
      pageAvailability: vi.fn(async () => true),
      destroy: vi.fn(),
    };
    const internals = controller as unknown as {
      session: typeof fakeSession;
      maxInMemoryBytes: number;
    };
    internals.session = fakeSession;
    internals.maxInMemoryBytes = 100 * 1024 * 1024;

    const fakeRuntime = { hasFullDocBytes: () => false } as never;
    await expect(controller.maybeMaterialize(fakeRuntime, "saveDocument")).rejects.toMatchObject({
      code: "STREAMING_MEMORY_LIMIT_EXCEEDED",
    });
    await expect(controller.maybeMaterialize(fakeRuntime, "applyRedactions")).rejects.toMatchObject(
      { code: "STREAMING_MEMORY_LIMIT_EXCEEDED" },
    );
    expect(fakeSession.materializeFullBytes).not.toHaveBeenCalled();

    // Per-page link & form queries must NOT trigger full materialization.
    await expect(controller.maybeMaterialize(fakeRuntime, "getPageLinks")).resolves.toBeUndefined();
    await expect(
      controller.maybeMaterialize(fakeRuntime, "getFormFields"),
    ).resolves.toBeUndefined();
    controller.close();
  });

  it("routes large Blob RandomAccessSource PDFs through Worker openProgressive without full open()", async () => {
    const { blob } = makeSparseBlob(VIRTUAL_1_2_GB);
    const openProgressive = vi.fn(async () => ({
      document: {
        title: "huge.pdf",
        mimeType: "application/pdf",
        pageCount: 100,
        pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 as const }],
        outline: [],
      },
      stats: {
        active: true,
        linearized: true,
        totalBytes: VIRTUAL_1_2_GB,
        loadedBytes: 512 * 1024,
        requestCount: 2,
        rangeSupported: true,
        fallbackToFullGet: false,
        firstPageReady: true,
      },
    }));
    const open = vi.fn();
    const fakeWorker = {
      init: vi.fn(async () => "1"),
      openProgressive,
      open,
    } as unknown as PdfWorkerClient;

    const ra = createBlobRandomAccessSource(blob, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]));
    const doc = await loadPdfWasmFromSource(
      fakeWorker,
      {
        bytes: ra.headerBytes,
        totalSize: VIRTUAL_1_2_GB,
        randomAccess: ra,
        fileName: "huge.pdf",
        mimeType: "application/pdf",
      },
      { assetsPath: "/vellum-assets", maxDocumentBytes: 100 * 1024 * 1024 },
      (p) => p,
      () => {},
    );
    expect(doc.pageCount).toBe(100);
    expect(open).not.toHaveBeenCalled();
    expect(openProgressive).toHaveBeenCalledWith(
      expect.objectContaining({
        blob,
        fileName: "huge.pdf",
        maxInMemoryBytes: 100 * 1024 * 1024,
      }),
    );
  });
});
