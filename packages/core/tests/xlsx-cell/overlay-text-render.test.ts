import { describe, expect, it } from "vitest";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { renderWithoutOverlayText } from "../../src/worker/pdfium-render-overlay.js";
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
      renderWithoutOverlayText(pdfium, page, ids, () => {
        seen = flags();
      });
      return seen;
    };
    expect(during()).toEqual([4, 4, 4]);
    expect(during(new Set(["in-store", "foreign"]))).toEqual([6, 4, 4]);
    expect(flags()).toEqual([4, 4, 4]);
    expect(() =>
      renderWithoutOverlayText(pdfium, page, new Set(["in-store"]), () => {
        throw new Error("render failed");
      }),
    ).toThrow("render failed");
    expect(flags()).toEqual([4, 4, 4]);
    pdfium._FPDF_ClosePage(page);
    pdfium._FPDF_CloseDocument(docHandle);
  });
});
