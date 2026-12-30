import { describe, expect, it } from "vitest";
import {
  markImportedAnnotPagesChanged,
  restoreImportedPdfAnnotations,
} from "../../src/worker/pdfium-annot-sync.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import {
  overlayAnnotations,
  renderWithoutOverlayText,
} from "../../src/worker/pdfium-render-overlay.js";
import { annotationPdf, HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

const freeText = (extra: string) =>
  `<< /Type /Annot /Subtype /FreeText /Rect [50 420 230 470] /DA (/Helv 12 Tf 0 g) /Contents (x) /F 4 ${extra} >>`;

describe.skipIf(!HAS_WASM)("#2537 text boxes a viewer draws itself", () => {
  it("are hidden only when asked, only if imported, and only while painting", async () => {
    const { pdfium } = await loadWasm();
    const bytes = annotationPdf([
      freeText("/NM (in-store) /VellumType (FreeText)"),
      freeText("/NM (not-imported) /VellumType (FreeText)"),
      freeText("/NM (foreign)"),
    ]);
    const { docHandle } = loadPdfBytesHandle(pdfium, bytes);
    const page = pdfium._FPDF_LoadPage(docHandle, 0);
    const flags = () =>
      [0, 1, 2].map((i) => {
        const annot = pdfium._FPDFPage_GetAnnot(page, i);
        const value = pdfium._FPDFAnnot_GetFlags?.(annot);
        pdfium._FPDFPage_CloseAnnot(annot);
        return value;
      });
    const during = (ids?: Set<string>) => {
      let seen: unknown;
      const overlay = ids && { named: ids, namelessNoteIndices: new Set<number>() };
      renderWithoutOverlayText(pdfium, page, overlay, () => {
        seen = flags();
      });
      return seen;
    };
    expect(during()).toEqual([4, 4, 4]);
    expect(during(new Set(["in-store", "foreign"]))).toEqual([6, 4, 4]);
    expect(flags()).toEqual([4, 4, 4]);
    expect(() =>
      renderWithoutOverlayText(
        pdfium,
        page,
        { named: new Set(["in-store"]), namelessNoteIndices: new Set<number>() },
        () => {
          throw new Error("render failed");
        },
      ),
    ).toThrow("render failed");
    expect(flags()).toEqual([4, 4, 4]);
    pdfium._FPDF_ClosePage(page);
    pdfium._FPDF_CloseDocument(docHandle);
  });

  it("matches nameless notes by imported index only while their page mapping is current #4529", async () => {
    const { pdfium } = await loadWasm();
    const note = "<< /Type /Annot /Subtype /Text /Rect [50 420 70 440] /F 4 >>";
    const elsewhere = note.replace(/>>$/, "/NM (different-page) >>");
    const bytes = annotationPdf([note, note, elsewhere]);
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes);
    const page = pdfium._FPDF_LoadPage(docHandle, 0);
    const store = 4529;
    restoreImportedPdfAnnotations(store, {
      pagesChanged: false,
      entries: new Map([
        ["pdf-annot-p0-0", { id: "pdf-annot-p0-0", hasNm: false, pageIndex: 0, annotIndex: 0 }],
        ["different-page", { id: "different-page", hasNm: true, pageIndex: 1, annotIndex: 0 }],
      ]),
    });
    const flags = () =>
      [0, 1, 2].map((i) => {
        const annot = pdfium._FPDFPage_GetAnnot(page, i);
        try {
          return pdfium._FPDFAnnot_GetFlags?.(annot);
        } finally {
          pdfium._FPDFPage_CloseAnnot(annot);
        }
      });
    try {
      renderWithoutOverlayText(pdfium, page, overlayAnnotations(store, 0), () => {
        expect(flags()).toEqual([6, 4, 4]);
      });
      expect(flags()).toEqual([4, 4, 4]);
      renderWithoutOverlayText(pdfium, page, overlayAnnotations(store, 1), () => {
        expect(flags()).toEqual([4, 4, 6]);
      });
      markImportedAnnotPagesChanged(store);
      renderWithoutOverlayText(pdfium, page, overlayAnnotations(store, 0), () => {
        expect(flags()).toEqual([4, 4, 6]);
      });
    } finally {
      restoreImportedPdfAnnotations(store, null);
      pdfium._FPDF_ClosePage(page);
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
    }
  });
});
