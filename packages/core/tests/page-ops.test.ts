import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfDocument,
  movePdfPage,
  rotatePdfPage,
  savePdfDocument,
} from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function createMockPdfium() {
  const mem = new ArrayBuffer(1024);
  const heapU8 = new Uint8Array(mem);
  const heap32 = new Int32Array(mem);
  const callbacks = new Map<number, (...args: number[]) => number>();
  let nextPtr = 64;
  let nextFn = 10;
  let pageRotation = 1;
  const freed: number[] = [];
  const removedFns: number[] = [];

  // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
  const pdfium = {
    HEAPU8: heapU8,
    HEAP32: heap32,
    HEAPF64: new Float64Array(mem),
    _malloc: (size: number) => {
      const ptr = (nextPtr + 7) & ~7;
      nextPtr = ptr + size;
      return ptr;
    },
    _free: (ptr: number) => {
      freed.push(ptr);
    },
    _FPDFPage_Delete: vi.fn(),
    _FPDF_LoadPage: vi.fn(() => 99),
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_GetRotation: vi.fn(() => pageRotation),
    _FPDFPage_SetRotation: vi.fn((_page: number, rot: number) => {
      pageRotation = rot;
    }),
    _FPDF_MovePages: vi.fn(() => 1),
    _FPDF_LoadMemDocument: vi.fn(() => 77),
    _FPDF_CloseDocument: vi.fn(),
    _FPDF_ImportPages: vi.fn(() => 1),
    addFunction: (fn: (...args: number[]) => number) => {
      const id = nextFn++;
      callbacks.set(id, fn);
      return id;
    },
    removeFunction: (id: number) => {
      removedFns.push(id);
      callbacks.delete(id);
    },
    _FPDF_SaveAsCopy: vi.fn((_doc: number, structPtr: number) => {
      const cbId = heap32[(structPtr >> 2) + 1];
      const writer = callbacks.get(cbId);
      if (!writer) return 0;
      const chunk1 = new TextEncoder().encode("%PDF-1.7\n");
      const chunk2 = new TextEncoder().encode("%%EOF");
      heapU8.set(chunk1, 512);
      writer(structPtr, 512, chunk1.byteLength);
      heapU8.set(chunk2, 544);
      writer(structPtr, 544, chunk2.byteLength);
      return 1;
    }),
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols

  return { pdfium, freed, removedFns, getRotation: () => pageRotation };
}

describe("pdfium-page-ops", () => {
  it("validates deletePage bounds and protects the last remaining page", () => {
    const { pdfium } = createMockPdfium();
    expect(() => deletePdfPage(pdfium, 1, 0, 1)).toThrowError(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    expect(() => deletePdfPage(pdfium, 1, 2, 2)).toThrowError(
      expect.objectContaining({ code: "INVALID_PAGE_INDEX" }),
    );
    deletePdfPage(pdfium, 1, 1, 3);
    expect(pdfium._FPDFPage_Delete).toHaveBeenCalledWith(1, 1);
  });

  it("rotates pages with modulo-4 wraparound and closes page handle", () => {
    const { pdfium, getRotation } = createMockPdfium();
    rotatePdfPage(pdfium, 1, 0, 270, 2);
    expect(getRotation()).toBe(0);
    expect(pdfium._FPDF_ClosePage).toHaveBeenCalledWith(99);
  });

  it("moves pages with int32 buffer and PDFium final destination indexing (#198)", () => {
    const { pdfium, freed } = createMockPdfium();
    movePdfPage(pdfium, 1, 1, 1, 3);
    expect(pdfium._FPDF_MovePages).not.toHaveBeenCalled();

    movePdfPage(pdfium, 1, 0, 2, 3);
    expect(pdfium._FPDF_MovePages).toHaveBeenCalledWith(1, expect.any(Number), 1, 2);
    expect(freed.length).toBe(1);
  });

  it("reorders 2-page and 3-page documents forward, backward, and to the end (#198)", () => {
    const runMove = (initial: string[], from: number, to: number) => {
      const order = [...initial];
      const mem = new ArrayBuffer(64);
      const heap32 = new Int32Array(mem);
      // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
      const mod = {
        HEAP32: heap32,
        _malloc: () => 16,
        _free: vi.fn(),
        _FPDF_MovePages: vi.fn((_doc: number, idxPtr: number, count: number, dest: number) => {
          if (count !== 1 || dest < 0 || dest >= order.length) return 0;
          const src = heap32[idxPtr >> 2];
          const [moved] = order.splice(src, 1);
          order.splice(dest, 0, moved);
          return 1;
        }),
      } as unknown as PdfiumModule;
      // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols
      movePdfPage(mod, 1, from, to, order.length);
      return order;
    };

    expect(runMove(["A", "B", "C"], 0, 1)).toEqual(["B", "A", "C"]);
    expect(runMove(["A", "B", "C"], 0, 2)).toEqual(["B", "C", "A"]);
    expect(runMove(["A", "B", "C"], 1, 2)).toEqual(["A", "C", "B"]);
    expect(runMove(["A", "B", "C"], 2, 0)).toEqual(["C", "A", "B"]);
    expect(runMove(["A", "B", "C"], 1, 0)).toEqual(["B", "A", "C"]);
    expect(runMove(["A", "B"], 0, 1)).toEqual(["B", "A"]);
  });

  it("merges source PDF and cleans up document & heap buffer", () => {
    const { pdfium, freed } = createMockPdfium();
    expect(() => mergePdfDocument(pdfium, 1, new Uint8Array(), 2)).toThrowError(
      expect.objectContaining({ code: "DOCUMENT_OPEN_FAILED" }),
    );
    mergePdfDocument(pdfium, 1, new Uint8Array([37, 80, 68, 70]), 2);
    expect(pdfium._FPDF_ImportPages).toHaveBeenCalledWith(1, 77, 0, 2);
    expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledWith(77);
    expect(freed.length).toBe(1);
  });

  it("closes the temporary document if the page index allocation fails (#1406)", () => {
    const { pdfium, freed } = createMockPdfium();
    pdfium._FPDF_CreateNewDocument = () => 42;
    pdfium._FPDF_ImportPagesByIndex = () => 1;
    vi.spyOn(pdfium, "_malloc").mockReturnValueOnce(0);
    const extract = () => extractPdfPages(pdfium, 1, [0], 2, new Uint8Array());
    expect(extract).toThrowError(expect.objectContaining({ code: "RENDER_FAILED" }));
    expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledWith(42);
    expect(freed).toEqual([]);
    expect(new TextDecoder().decode(extract())).toBe("%PDF-1.7\n%%EOF");
    expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledTimes(2);
    expect(freed).toHaveLength(2);
  });

  it("removes the writer when its struct allocation fails and can save again (#1406)", () => {
    const { pdfium, freed, removedFns } = createMockPdfium();
    vi.spyOn(pdfium, "_malloc").mockReturnValueOnce(0);
    expect(() => savePdfDocument(pdfium, 1)).toThrowError(
      expect.objectContaining({ code: "RENDER_FAILED" }),
    );
    expect(removedFns).toEqual([10]);
    expect(freed).toEqual([]);
    expect(new TextDecoder().decode(savePdfDocument(pdfium, 1))).toBe("%PDF-1.7\n%%EOF");
    expect(removedFns).toEqual([10, 11]);
    expect(freed).toHaveLength(1);
  });

  it("saves PDF copy via FPDF_FILEWRITE callback and cleans up function table", () => {
    const { pdfium, freed, removedFns } = createMockPdfium();
    const saved = savePdfDocument(pdfium, 1);
    expect(new TextDecoder().decode(saved)).toBe("%PDF-1.7\n%%EOF");
    expect(freed.length).toBe(1);
    expect(removedFns.length).toBe(1);
  });
});

describe("VellumEngine page manipulation and save API", () => {
  it("updates document info, clamps currentPage, and guards unsupported adapters", async () => {
    const twoPages: DocumentInfo = {
      title: "doc.pdf",
      mimeType: "application/pdf",
      pageCount: 2,
      pages: [
        { pageIndex: 0, width: 600, height: 800, rotation: 0 },
        { pageIndex: 1, width: 600, height: 800, rotation: 0 },
      ],
      outline: [],
    };
    const onePage: DocumentInfo = {
      ...twoPages,
      pageCount: 1,
      pages: [twoPages.pages[0]],
    };
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

    const adapter: DocumentAdapter = {
      id: "page-ops-mock",
      canHandle: () => true,
      load: vi.fn(async () => twoPages),
      renderPage: vi.fn(async () => undefined),
      deletePage: vi.fn(async () => onePage),
      rotatePage: vi.fn(async () => twoPages),
      movePage: vi.fn(async () => twoPages),
      mergeDocument: vi.fn(async () => twoPages),
      saveDocument: vi.fn(async () => pdfBytes),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    await expect(engine.deletePage(0)).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });

    await engine.load(pdfBytes);
    engine.setCurrentPage(2);
    expect(engine.getState().currentPage).toBe(2);

    await engine.deletePage(1);
    expect(engine.getState().document?.pageCount).toBe(1);
    expect(engine.getState().currentPage).toBe(1);

    await engine.rotatePage(0, 90);
    await engine.movePage(0, 0);
    await engine.mergeDocument(pdfBytes);
    expect(await engine.saveDocument()).toEqual(pdfBytes);

    const plainEngine = new VellumEngine({
      adapters: [
        {
          id: "plain",
          canHandle: () => true,
          load: adapter.load,
          renderPage: adapter.renderPage,
          dispose: vi.fn(),
        },
      ],
    });
    await plainEngine.load(pdfBytes);
    await expect(plainEngine.saveDocument()).rejects.toMatchObject({
      code: "PAGE_OPERATION_FAILED",
    });
  });
});
