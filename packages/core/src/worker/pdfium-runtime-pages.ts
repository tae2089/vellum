import { VellumError } from "../errors.js";
import type { PageInfo, Rotation } from "../types.js";
import { swizzleBgraToRgba } from "./bgra-swizzle.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { assertSafeRenderDimensions, MAX_PDF_PAGE_COUNT } from "./render-limits.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;
const FPDF_ANNOT = 0x01;
const FPDF_LCD_TEXT = 0x02;

export function renderPageBitmapToRgba(
  pdfium: PdfiumModule,
  page: number,
  pageIndex: number,
  pixelWidth: number,
  pixelHeight: number,
  rotation: Rotation,
): ArrayBuffer {
  assertSafeRenderDimensions(pixelWidth, pixelHeight);
  const byteSize = pixelWidth * pixelHeight * 4;
  const bufPtr = checkedMalloc(pdfium, byteSize, "render bitmap");
  const bitmap = pdfium._FPDFBitmap_CreateEx(
    pixelWidth,
    pixelHeight,
    FPDF_BITMAP_BGRA,
    bufPtr,
    pixelWidth * 4,
  );
  if (!bitmap) {
    pdfium._free(bufPtr);
    throw new VellumError("RENDER_FAILED", `Failed to allocate bitmap for page ${pageIndex + 1}`, {
      details: { pageIndex },
    });
  }
  try {
    pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, pixelWidth, pixelHeight, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(
      bitmap,
      page,
      0,
      0,
      pixelWidth,
      pixelHeight,
      (rotation / 90) & 3,
      FPDF_ANNOT | FPDF_LCD_TEXT,
    );
    return swizzleBgraToRgba(
      pdfium.HEAPU8.subarray(bufPtr, bufPtr + byteSize),
      pixelWidth,
      pixelHeight,
    ).buffer as ArrayBuffer;
  } finally {
    pdfium._FPDFBitmap_Destroy(bitmap);
    pdfium._free(bufPtr);
  }
}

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
