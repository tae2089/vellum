import { describe, expect, it, vi } from "vitest";
import { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";

const original = new Uint8Array([37, 80, 68, 70, 1]);
const replacement = new Uint8Array([37, 80, 68, 70, 2]);
const openFailure = expect.objectContaining({ code: "DOCUMENT_OPEN_FAILED" });

// biome-ignore-start lint/style/useNamingConvention: Mock PDFium and Rust WASM ABI symbols
function fixture(progressive = false) {
  const runtime = new PdfiumRuntime();
  const heap = new Uint8Array(4096);
  const live = new Set<number>();
  const released: string[] = [];
  let next = 64;
  let handle = 10;
  let store = 20;
  let index = 30;
  const allocate = (size: number) => {
    const ptr = next;
    next += (size + 7) & ~7;
    live.add(ptr);
    return ptr;
  };
  const pdfium = {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    _malloc: vi.fn(allocate),
    _free: (ptr: number) => {
      expect(live.delete(ptr)).toBe(true);
      released.push(`free:${ptr}`);
    },
    _FPDF_LoadMemDocument: vi.fn(() => ++handle),
    _FPDF_GetPageCount: vi.fn(() => 2),
    _FPDF_GetPageSizeByIndex: () => 0,
    _FPDF_LoadPage: () => 51,
    _FPDFPage_GetRotation: vi.fn(() => 1),
    _FPDFText_LoadPage: () => 0,
    _FPDF_ClosePage: vi.fn(),
    _FPDFBookmark_GetFirstChild: vi.fn(() => 0),
    _FPDF_CloseDocument: vi.fn((id: number) => released.push(`close:${id}`)),
    _FPDFDOC_InitFormFillEnvironment: vi.fn(() => 41),
    _FPDFDOC_ExitFormFillEnvironment: vi.fn(),
  };
  const core = {
    _vellum_rs_store_create: vi.fn(() => ++store),
    _vellum_rs_store_destroy: vi.fn(),
    _vellum_rs_index_create: vi.fn(() => ++index),
    _vellum_rs_index_destroy: vi.fn(),
    _vellum_rs_index_clear: vi.fn(),
  };
  Object.assign(runtime, { pdfium, core });
  const first = progressive
    ? runtime.openExternalDocHandle(11, "original.pdf")
    : runtime.open(original, "original.pdf");
  handle = 11;
  runtime.markDirty();
  expect(runtime.getOrCreateFormHandle()).toBe(41);
  const active = new Set(live);
  released.length = 0;
  const nextPtr = next;

  function expectPreserved() {
    expect(runtime.requireDoc().docHandle).toBe(11);
    expect(runtime.requireDoc().pages).toBe(first.pages);
    expect(runtime.requireStore().storeHandle).toBe(21);
    expect(runtime.isDirty()).toBe(true);
    expect(runtime.hasFullDocBytes()).toBe(!progressive);
    if (!progressive) expect(runtime.readDocBytes()).toEqual(original);
    expect(pdfium._FPDFDOC_ExitFormFillEnvironment).not.toHaveBeenCalled();
    expect(runtime.getOrCreateFormHandle()).toBe(41);
    expect(pdfium._FPDFDOC_InitFormFillEnvironment).toHaveBeenCalledTimes(1);
    expect(core._vellum_rs_store_destroy).not.toHaveBeenCalledWith(21);
    expect(core._vellum_rs_index_destroy).not.toHaveBeenCalledWith(31);
    expect(pdfium._FPDF_CloseDocument).not.toHaveBeenCalledWith(11);
    expect(live).toEqual(active);
  }
  return { runtime, pdfium, core, live, released, nextPtr, allocate, expectPreserved };
}

describe("PDF candidate validation before replacing the active document (#1590, #1591)", () => {
  it("refreshes edited pages and their lazy rotation even when the active outline fails", () => {
    const { runtime, pdfium } = fixture();
    runtime.getPageText(0);
    expect(runtime.requireDoc().pages[0].rotation).toBe(90);
    pdfium._FPDF_GetPageCount.mockReturnValue(1);
    pdfium._FPDFPage_GetRotation.mockReturnValue(2);
    pdfium._FPDFBookmark_GetFirstChild.mockImplementationOnce(() => {
      throw new Error("Outline unavailable");
    });
    expect(() => runtime.refreshDocumentInfo()).toThrow("Outline unavailable");
    expect(runtime.requireDoc().pageCount).toBe(1);
    expect(() => runtime.getPageText(1)).toThrow(
      expect.objectContaining({ code: "INVALID_PAGE_INDEX" }),
    );
    runtime.getPageText(0);
    expect(runtime.requireDoc().pages[0].rotation).toBe(180);
    expect(pdfium._FPDFPage_GetRotation).toHaveBeenCalledTimes(2);
    runtime.close();
  });

  for (const mode of ["open", "external", "reload"]) {
    it.each(["pages", "outline"])(
      `preserves the current document on ${mode} %s failure`,
      (step) => {
        const { runtime, pdfium, core, live, released, nextPtr, expectPreserved } = fixture();
        const replace = (externalHandle: number) => {
          if (mode === "external") return runtime.openExternalDocHandle(externalHandle, "new.pdf");
          if (mode === "reload") return runtime.reloadPdfBytesPreservingState(replacement);
          return runtime.open(replacement, "new.pdf");
        };
        if (step === "pages") {
          pdfium._FPDF_GetPageCount.mockReturnValueOnce(0);
          expect(() => replace(12)).toThrow(openFailure);
        } else {
          const error = new Error("Could not read the outline");
          pdfium._FPDFBookmark_GetFirstChild.mockImplementationOnce(() => {
            throw error;
          });
          expect(() => replace(12)).toThrow(error);
        }
        expectPreserved();
        expect(pdfium._FPDF_CloseDocument.mock.calls).toEqual([[12]]);
        expect(core._vellum_rs_store_create).toHaveBeenCalledTimes(1);
        if (mode !== "external") {
          expect(released.slice(-2)).toEqual(["close:12", `free:${nextPtr}`]);
        }

        const next = replace(13);
        expect(next.title).toBe(mode === "reload" ? "original.pdf" : "new.pdf");
        expect(runtime.requireDoc().docHandle).toBe(13);
        expect(runtime.requireStore().storeHandle).toBe(mode === "reload" ? 21 : 22);
        expect(runtime.isDirty()).toBe(mode === "reload");
        expect(pdfium._FPDF_CloseDocument.mock.calls).toEqual([[12], [11]]);
        expect(pdfium._FPDFDOC_ExitFormFillEnvironment).toHaveBeenCalledExactlyOnceWith(41);
        if (mode !== "external") expect(runtime.readDocBytes()).toEqual(replacement);
        runtime.close();
        expect(live.size).toBe(0);
        expect(pdfium._FPDF_CloseDocument.mock.calls).toEqual([[12], [11], [13]]);
      },
    );
  }

  it("retries materialization without dropping the active progressive handle or store", () => {
    const { runtime, pdfium, live, expectPreserved } = fixture(true);
    pdfium._FPDF_GetPageCount.mockReturnValueOnce(10_001);
    expect(() => runtime.reloadPdfBytesPreservingState(replacement)).toThrow(openFailure);
    expectPreserved();
    const info = runtime.reloadPdfBytesPreservingState(replacement);
    expect(info.title).toBe("original.pdf");
    expect(runtime.readDocBytes()).toEqual(replacement);
    expect(runtime.requireStore().storeHandle).toBe(21);
    expect(pdfium._FPDF_CloseDocument.mock.calls).toEqual([[12], [11]]);
    runtime.close();
    expect(live.size).toBe(0);
  });

  it("releases a temporary store when the new search index fails to initialize", () => {
    const { runtime, core, pdfium, expectPreserved } = fixture();
    core._vellum_rs_index_create.mockImplementationOnce(() => {
      throw new Error("Index unavailable");
    });
    expect(() => runtime.open(replacement, "new.pdf")).toThrow("Index unavailable");
    expectPreserved();
    expect(core._vellum_rs_store_destroy).toHaveBeenCalledExactlyOnceWith(22);
    expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledExactlyOnceWith(12);
    runtime.close();
  });

  it("keeps the current store if creating a replacement store fails", () => {
    const { runtime, core, pdfium, expectPreserved } = fixture();
    core._vellum_rs_store_create.mockReturnValueOnce(0);
    expect(() => runtime.openExternalDocHandle(12, "new.pdf")).toThrow(openFailure);
    expectPreserved();
    expect(core._vellum_rs_store_destroy).not.toHaveBeenCalled();
    expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledExactlyOnceWith(12);
    runtime.close();
  });

  it("keeps active bytes and closes a candidate if metadata allocation fails", () => {
    const { runtime, pdfium, allocate, expectPreserved } = fixture();
    pdfium._malloc.mockImplementationOnce(allocate).mockReturnValueOnce(0);
    expect(() => runtime.openExternalDocHandle(12, "new.pdf")).toThrow(
      expect.objectContaining({ code: "RENDER_FAILED" }),
    );
    expectPreserved();
    expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledExactlyOnceWith(12);
    runtime.close();
  });

  it("releases candidate bytes if PDFium cannot return a document handle", () => {
    const { runtime, pdfium, expectPreserved } = fixture();
    pdfium._FPDF_LoadMemDocument.mockImplementationOnce(() => {
      throw new Error("Open interrupted");
    });
    expect(() => runtime.open(replacement, "new.pdf")).toThrow("Open interrupted");
    expectPreserved();
    expect(pdfium._FPDF_CloseDocument).not.toHaveBeenCalled();
    runtime.close();
  });
});
// biome-ignore-end lint/style/useNamingConvention: Mock PDFium and Rust WASM ABI symbols
