import type { FormFieldDraft } from "../form-builder.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_ANNOT_WIDGET = 20;

function allocUtf16(pdfium: PdfiumModule, value: string): number {
  const ptr = checkedMalloc(pdfium, (value.length + 1) * 2, "form builder utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

/**
 * Creates a PDFium Widget annotation on the given page for a `FormFieldDraft`.
 * Returns the newly created annotation index, or `-1` on failure.
 */
export function createPdfFormWidget(
  pdfium: PdfiumModule,
  docHandle: number,
  draft: FormFieldDraft,
  pageWidth: number,
  pageHeight: number,
): number {
  const page = pdfium._FPDF_LoadPage(docHandle, draft.pageIndex);
  if (!page) return -1;
  const annot = pdfium._FPDFPage_CreateAnnot(page, FPDF_ANNOT_WIDGET);
  if (!annot) {
    pdfium._FPDF_ClosePage(page);
    return -1;
  }

  const rectPtr = checkedMalloc(pdfium, 16, "form widget rect");
  const keyT = allocUtf8Checked(pdfium, "T", "form widget key T");
  const valT = allocUtf16(pdfium, draft.name);
  const keyV = draft.defaultValue ? allocUtf8Checked(pdfium, "V", "form widget key V") : 0;
  const valV = draft.defaultValue ? allocUtf16(pdfium, draft.defaultValue) : 0;
  try {
    const base = rectPtr >> 2;
    pdfium.HEAPF32[base] = draft.rect.left * pageWidth;
    pdfium.HEAPF32[base + 1] = (1 - draft.rect.top - draft.rect.height) * pageHeight;
    pdfium.HEAPF32[base + 2] = (draft.rect.left + draft.rect.width) * pageWidth;
    pdfium.HEAPF32[base + 3] = (1 - draft.rect.top) * pageHeight;
    pdfium._FPDFAnnot_SetRect(annot, rectPtr);
    pdfium._FPDFAnnot_SetStringValue(annot, keyT, valT);
    if (keyV && valV) {
      pdfium._FPDFAnnot_SetStringValue(annot, keyV, valV);
    }
    pdfium._FPDFPage_GenerateContent(page);
    return Math.max(0, pdfium._FPDFPage_GetAnnotCount(page) - 1);
  } finally {
    if (valV) pdfium._free(valV);
    if (keyV) pdfium._free(keyV);
    pdfium._free(valT);
    pdfium._free(keyT);
    pdfium._free(rectPtr);
    pdfium._FPDFPage_CloseAnnot(annot);
    pdfium._FPDF_ClosePage(page);
  }
}
