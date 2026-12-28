import { readAnnotString } from "./pdfium-annot-read.js";
import { getImportedPdfAnnotations } from "./pdfium-annot-sync.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_ANNOT_FREETEXT = 3;
const FPDF_ANNOT_FLAG_HIDDEN = 2;

/** The annotations that reached the store, which a viewer can therefore draw itself. */
export function overlayTextIds(storeHandle: number): ReadonlySet<string> {
  return new Set(getImportedPdfAnnotations(storeHandle)?.entries.keys());
}

/**
 * A caller that draws the annotation layer itself asks for the text boxes Vellum saved to be left
 * out of the bitmap: PDFium's copy sits elsewhere and drops Korean (#2537). Only those in
 * `drawnElsewhere` are hidden, and only while `render` runs, so nothing saved later carries the
 * flag. Without it, as for headless rendering and thumbnails, the page is painted whole.
 */
export function renderWithoutOverlayText(
  pdfium: PdfiumModule,
  page: number,
  drawnElsewhere: ReadonlySet<string> | undefined,
  render: () => void,
): void {
  if (!drawnElsewhere?.size) {
    render();
    return;
  }
  const hidden: { annot: number; flags: number }[] = [];
  const count = pdfium._FPDFPage_GetAnnotCount?.(page) ?? 0;
  try {
    for (let i = 0; i < count && pdfium._FPDFAnnot_SetFlags; i++) {
      const annot = pdfium._FPDFPage_GetAnnot(page, i);
      if (!annot) continue;
      if (
        pdfium._FPDFAnnot_GetSubtype(annot) === FPDF_ANNOT_FREETEXT &&
        readAnnotString(pdfium, annot, "VellumType", 32) === "FreeText" &&
        drawnElsewhere.has(readAnnotString(pdfium, annot, "NM").trim())
      ) {
        const flags = pdfium._FPDFAnnot_GetFlags?.(annot) ?? 0;
        pdfium._FPDFAnnot_SetFlags(annot, flags | FPDF_ANNOT_FLAG_HIDDEN);
        hidden.push({ annot, flags });
      } else pdfium._FPDFPage_CloseAnnot(annot);
    }
    render();
  } finally {
    for (const { annot, flags } of hidden) {
      pdfium._FPDFAnnot_SetFlags?.(annot, flags);
      pdfium._FPDFPage_CloseAnnot(annot);
    }
  }
}
