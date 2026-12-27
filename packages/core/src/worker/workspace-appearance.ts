import { hasPdfByteToken } from "../pdf-object-parser.js";
import type {
  ImportedPdfAnnotationEntry,
  ImportedPdfAnnotationTracker,
} from "./pdfium-annot-import.js";
import { readAnnotString } from "./pdfium-annot-read.js";
import { loadPdfBytesHandle, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

function clearGeneratedAppearance(
  pdfium: PdfiumModule,
  page: number,
  entry: ImportedPdfAnnotationEntry,
  generated: number,
): boolean {
  const annot = pdfium._FPDFPage_GetAnnot(page, entry.annotIndex);
  if (!annot) return false;
  try {
    if (pdfium._FPDFAnnot_GetSubtype(annot) !== 5 || !pdfium._FPDFAnnot_HasKey?.(annot, generated))
      return false;
    const name = readAnnotString(pdfium, annot, "NM").trim();
    if (name !== (entry.hasNm ? entry.id : "")) return false;
    return !!pdfium._FPDFAnnot_SetAP(annot, 0, 0);
  } finally {
    pdfium._FPDFPage_CloseAnnot(annot);
  }
}

// Rendering a square adds /AP. With /AP present PDFium stops returning /C and
// /IC on import, so a form-only tab switch appears to edit the annotation.
// Drop only viewer-generated appearances on a private copy of the tab bytes.
export function saveUnbakedPdf(
  pdfium: PdfiumModule,
  source: number,
  password: string | undefined,
  workspace?: ImportedPdfAnnotationTracker | null,
): ArrayBuffer {
  const bytes = savePdfDocument(pdfium, source);
  if (!workspace || workspace.pagesChanged || !pdfium._FPDFAnnot_HasKey) return bytes;
  const pages = new Map<number, ImportedPdfAnnotationEntry[]>();
  for (const entry of workspace.entries.values()) {
    if (!entry.squareWithoutAppearance) continue;
    const entries = pages.get(entry.pageIndex) ?? [];
    entries.push(entry);
    pages.set(entry.pageIndex, entries);
  }
  const data = new Uint8Array(bytes);
  if (!pages.size || !hasPdfByteToken(data, "/PDFIUM_HasGeneratedAP")) return bytes;
  const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, data, password, true);
  try {
    let changed = false;
    withWasmBuffers(pdfium, ({ utf8 }) => {
      const generated = utf8("PDFIUM_HasGeneratedAP", "generated appearance");
      for (const [pageIndex, entries] of pages) {
        const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
        if (!page) continue;
        try {
          for (const entry of entries) {
            if (clearGeneratedAppearance(pdfium, page, entry, generated)) changed = true;
          }
        } finally {
          pdfium._FPDF_ClosePage(page);
        }
      }
    });
    return changed ? savePdfDocument(pdfium, docHandle) : bytes;
  } finally {
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  }
}
