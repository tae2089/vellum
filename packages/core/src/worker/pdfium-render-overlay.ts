import { readAnnotString } from "./pdfium-annot-read.js";
import { getImportedPdfAnnotations } from "./pdfium-annot-sync.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_ANNOT_TEXT = 1;
const FPDF_ANNOT_FREETEXT = 3;
const FPDF_ANNOT_FLAG_HIDDEN = 2;

export interface OverlayAnnotations {
  named: ReadonlySet<string>;
  namelessNoteIndices: ReadonlySet<number>;
}

/** The annotations that reached the store, which a viewer can therefore draw itself. */
export function overlayAnnotations(storeHandle: number, pageIndex: number): OverlayAnnotations {
  const tracker = getImportedPdfAnnotations(storeHandle);
  const named = new Set<string>();
  const namelessNoteIndices = new Set<number>();
  for (const entry of tracker?.entries.values() ?? []) {
    if (!tracker?.pagesChanged && entry.pageIndex !== pageIndex) continue;
    if (entry.hasNm) named.add(entry.id);
    else if (!tracker?.pagesChanged) namelessNoteIndices.add(entry.annotIndex);
  }
  return { named, namelessNoteIndices };
}

function isDrawnElsewhere(
  pdfium: PdfiumModule,
  annot: number,
  index: number,
  overlay: OverlayAnnotations,
): boolean {
  const subtype = pdfium._FPDFAnnot_GetSubtype(annot);
  const isNote = subtype === FPDF_ANNOT_TEXT;
  if (
    !isNote &&
    !(
      subtype === FPDF_ANNOT_FREETEXT &&
      readAnnotString(pdfium, annot, "VellumType", 32) === "FreeText"
    )
  ) {
    return false;
  }
  const id = readAnnotString(pdfium, annot, "NM").trim();
  return id ? overlay.named.has(id) : isNote && overlay.namelessNoteIndices.has(index);
}

/**
 * A caller that draws the annotation layer itself asks for notes and Vellum text boxes to be left
 * out of the bitmap. Only those in `drawnElsewhere` are hidden, and only while `render` runs, so
 * nothing saved later carries the flag. Headless rendering and thumbnails paint the page whole.
 */
export function renderWithoutOverlayText(
  pdfium: PdfiumModule,
  page: number,
  drawnElsewhere: OverlayAnnotations | undefined,
  render: () => void,
): void {
  if (
    !(drawnElsewhere?.named.size || drawnElsewhere?.namelessNoteIndices.size) ||
    !pdfium._FPDFAnnot_GetFlags ||
    !pdfium._FPDFAnnot_SetFlags
  ) {
    render();
    return;
  }
  const hidden: { annot: number; flags: number }[] = [];
  const count = pdfium._FPDFPage_GetAnnotCount?.(page) ?? 0;
  try {
    for (let i = 0; i < count; i++) {
      const annot = pdfium._FPDFPage_GetAnnot(page, i);
      if (!annot) continue;
      let restore = false;
      try {
        if (!isDrawnElsewhere(pdfium, annot, i, drawnElsewhere)) continue;
        const flags = pdfium._FPDFAnnot_GetFlags(annot);
        if (!pdfium._FPDFAnnot_SetFlags(annot, flags | FPDF_ANNOT_FLAG_HIDDEN)) continue;
        hidden.push({ annot, flags });
        restore = true;
      } finally {
        if (!restore) pdfium._FPDFPage_CloseAnnot(annot);
      }
    }
    render();
  } finally {
    for (const { annot, flags } of hidden) {
      try {
        pdfium._FPDFAnnot_SetFlags(annot, flags);
      } finally {
        pdfium._FPDFPage_CloseAnnot(annot);
      }
    }
  }
}
