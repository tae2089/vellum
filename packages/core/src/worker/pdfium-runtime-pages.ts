import { VellumError } from "../errors.js";
import type { PageInfo, Rotation } from "../types.js";
import { swizzleBgraToRgba } from "./bgra-swizzle.js";
import { type OverlayAnnotations, renderWithoutOverlayText } from "./pdfium-render-overlay.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { addUserUnits } from "./pdfium-user-unit.js";
import { assertSafeRenderDimensions, MAX_PDF_PAGE_COUNT } from "./render-limits.js";
import { checkedMalloc, withWasmBuffers } from "./wasm-memory.js";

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
  drawnElsewhere?: OverlayAnnotations,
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
    renderWithoutOverlayText(pdfium, page, drawnElsewhere, () =>
      pdfium._FPDF_RenderPageBitmap(
        bitmap,
        page,
        0,
        0,
        pixelWidth,
        pixelHeight,
        (rotation / 90) & 3,
        FPDF_ANNOT | FPDF_LCD_TEXT,
      ),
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

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface PageBoxPdfiumModule extends PdfiumModule {
  _FPDFPage_GetCropBox?: (
    page: number,
    leftPtr: number,
    bottomPtr: number,
    rightPtr: number,
    topPtr: number,
  ) => number;
  _FPDFPage_GetMediaBox?: (
    page: number,
    leftPtr: number,
    bottomPtr: number,
    rightPtr: number,
    topPtr: number,
  ) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function readPageGeometry(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  width: number,
  height: number,
  boxPtr: number,
): { rotation: Rotation; cropBox?: readonly [number, number, number, number] } {
  const ext = pdfium as PageBoxPdfiumModule;
  if (
    typeof ext._FPDFPage_GetCropBox !== "function" &&
    typeof ext._FPDFPage_GetMediaBox !== "function"
  ) {
    return { rotation: 0 };
  }
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return { rotation: 0 };
  try {
    const rotation = (((pdfium._FPDFPage_GetRotation(page) & 3) * 90) % 360) as Rotation;
    const ok =
      ext._FPDFPage_GetCropBox?.(page, boxPtr, boxPtr + 4, boxPtr + 8, boxPtr + 12) ||
      ext._FPDFPage_GetMediaBox?.(page, boxPtr, boxPtr + 4, boxPtr + 8, boxPtr + 12);
    if (ok) {
      const f = boxPtr >> 2;
      const x0 = pdfium.HEAPF32[f] ?? 0;
      const y0 = pdfium.HEAPF32[f + 1] ?? 0;
      const x1 = pdfium.HEAPF32[f + 2] ?? width;
      const y1 = pdfium.HEAPF32[f + 3] ?? height;
      if (x1 > x0 && y1 > y0) return { rotation, cropBox: [x0, y0, x1, y1] };
    }
    return { rotation };
  } finally {
    pdfium._FPDF_ClosePage(page);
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
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const pages: PageInfo[] = [];
    const sizePtr = malloc(16, "page size");
    const boxPtr = malloc(16, "page box");
    for (let i = 0; i < count; i++) {
      const ok = pdfium._FPDF_GetPageSizeByIndex(docHandle, i, sizePtr, sizePtr + 8);
      const width = ok ? pdfium.HEAPF64[sizePtr >> 3] : 612;
      const height = ok ? pdfium.HEAPF64[(sizePtr + 8) >> 3] : 792;
      const geom = readPageGeometry(pdfium, docHandle, i, width, height, boxPtr);
      pages.push({
        pageIndex: i,
        width,
        height,
        rotation: geom.rotation,
        ...(geom.cropBox ? { cropBox: geom.cropBox } : {}),
      });
    }
    addUserUnits(pdfium, docHandle, pages);
    return pages;
  });
}
