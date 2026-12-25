import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { MAX_PDF_PAGE_COUNT } from "./render-limits.js";
import { checkedMalloc } from "./wasm-memory.js";

export function readPdfPagesInfo(pdfium: PdfiumModule, docHandle: number): PageInfo[] {
  const count = pdfium._FPDF_GetPageCount(docHandle);
  if (count <= 0 || count > MAX_PDF_PAGE_COUNT) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `PDF page count (${count}) exceeds maximum allowed (${MAX_PDF_PAGE_COUNT}).`,
    );
  }
  const pages: PageInfo[] = [];
  const sizePtr = checkedMalloc(pdfium, 16, "page size");
  try {
    for (let i = 0; i < count; i++) {
      const ok = pdfium._FPDF_GetPageSizeByIndex(docHandle, i, sizePtr, sizePtr + 8);
      const width = ok ? pdfium.HEAPF64[sizePtr >> 3] : 612;
      const height = ok ? pdfium.HEAPF64[(sizePtr + 8) >> 3] : 792;
      pages.push({ pageIndex: i, width, height, rotation: 0 });
    }
  } finally {
    pdfium._free(sizePtr);
  }
  return pages;
}
