// biome-ignore-all lint/style/useNamingConvention: mock PDFium C ABI exports
import { beforeEach, expect, it, vi } from "vitest";
import type { ImportedPdfAnnotationTracker } from "../src/worker/pdfium-annot-import.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { saveUnbakedPdf } from "../src/worker/workspace-appearance.js";

vi.mock("../src/worker/pdfium-page-ops.js", () => ({
  loadPdfBytesHandle: vi.fn(() => ({ docHandle: 9, dataPtr: 8 })),
  savePdfDocument: vi.fn(
    (_pdfium, doc) => new TextEncoder().encode(`/PDFIUM_HasGeneratedAP ${doc}`).buffer,
  ),
}));

function setup() {
  const pdfium = {
    HEAPU8: new Uint8Array(128),
    _malloc: () => 20,
    _free: vi.fn(),
    _FPDF_LoadPage: vi.fn(() => 10),
    _FPDF_ClosePage: vi.fn(),
    _FPDF_CloseDocument: vi.fn(),
    _FPDFPage_CloseAnnot: vi.fn(),
    _FPDFPage_GetAnnot: (_page: number, i: number) => i + 1,
    _FPDFAnnot_GetSubtype: (annot: number) => (annot === 4 ? 1 : 5),
    _FPDFAnnot_HasKey: (annot: number) => Number(annot !== 3),
    _FPDFAnnot_SetAP: vi.fn(() => 1),
  };
  const tracker: ImportedPdfAnnotationTracker = { pagesChanged: false, entries: new Map() };
  for (let i = 0; i < 5; i++) {
    const id = String(i);
    tracker.entries.set(id, {
      id,
      hasNm: i === 4,
      pageIndex: 0,
      annotIndex: i,
      squareWithoutAppearance: i !== 1,
    });
  }
  return { pdfium: pdfium as unknown as PdfiumModule, tracker };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("leaves authored appearances, other subtypes and stale identities alone", () => {
  const { pdfium, tracker } = setup();
  saveUnbakedPdf(pdfium, 1, "password", tracker);
  expect(loadPdfBytesHandle).toHaveBeenCalledWith(pdfium, expect.any(Uint8Array), "password", true);
  expect(pdfium._FPDF_LoadPage).toHaveBeenCalledExactlyOnceWith(9, 0);
  expect(pdfium._FPDFAnnot_SetAP).toHaveBeenCalledExactlyOnceWith(1, 0, 0);
  expect(savePdfDocument).toHaveBeenLastCalledWith(pdfium, 9);
  expect(pdfium._FPDF_CloseDocument).toHaveBeenCalledExactlyOnceWith(9);
  expect(pdfium._free).toHaveBeenCalledWith(8);
});

it("avoids a temporary document on normal saves and after page remapping", () => {
  const { pdfium, tracker } = setup();
  saveUnbakedPdf(pdfium, 1, undefined);
  tracker.pagesChanged = true;
  saveUnbakedPdf(pdfium, 1, undefined, tracker);
  expect(loadPdfBytesHandle).not.toHaveBeenCalled();
  expect(pdfium._FPDFAnnot_SetAP).not.toHaveBeenCalled();
});
