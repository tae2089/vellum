import type { AnnotationPoint, AnnotationRect } from "../annotation-types.js";
import type { NormalizedRect, PageInfo } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const DEVICE_COORD_SCALE = 10_000;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface CoordPdfiumModule extends PdfiumModule {
  _FPDF_PageToDevice?: (
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    pageX: number,
    pageY: number,
    deviceXPtr: number,
    deviceYPtr: number,
  ) => number;
  _FPDF_DeviceToPage?: (
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    deviceX: number,
    deviceY: number,
    pageXPtr: number,
    pageYPtr: number,
  ) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

/**
 * Projects a PDF user-space rectangle into normalized display coordinates `[0, 1]`
 * accounting for `/Rotate` and `/CropBox` via `_FPDF_PageToDevice` when available.
 */
export function pdfRectToNormalized(
  pdfium: PdfiumModule,
  page: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  pageInfo: Pick<PageInfo, "width" | "height">,
): NormalizedRect {
  const ext = pdfium as CoordPdfiumModule;
  if (page && typeof ext._FPDF_PageToDevice === "function") {
    const outPtr = checkedMalloc(pdfium, 8, "p2d out");
    try {
      const ok1 = ext._FPDF_PageToDevice(
        page,
        0,
        0,
        DEVICE_COORD_SCALE,
        DEVICE_COORD_SCALE,
        0,
        left,
        top,
        outPtr,
        outPtr + 4,
      );
      const x1 = pdfium.HEAP32[outPtr >> 2];
      const y1 = pdfium.HEAP32[(outPtr + 4) >> 2];
      const ok2 = ext._FPDF_PageToDevice(
        page,
        0,
        0,
        DEVICE_COORD_SCALE,
        DEVICE_COORD_SCALE,
        0,
        right,
        bottom,
        outPtr,
        outPtr + 4,
      );
      const x2 = pdfium.HEAP32[outPtr >> 2];
      const y2 = pdfium.HEAP32[(outPtr + 4) >> 2];
      if (ok1 && ok2) {
        const minX = Math.min(x1, x2) / DEVICE_COORD_SCALE;
        const maxX = Math.max(x1, x2) / DEVICE_COORD_SCALE;
        const minY = Math.min(y1, y2) / DEVICE_COORD_SCALE;
        const maxY = Math.max(y1, y2) / DEVICE_COORD_SCALE;
        return {
          left: minX,
          top: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxY - minY),
        };
      }
    } finally {
      pdfium._free(outPtr);
    }
  }
  const safeW = pageInfo.width > 0 ? pageInfo.width : 1;
  const safeH = pageInfo.height > 0 ? pageInfo.height : 1;
  const minX = Math.min(left, right);
  const maxX = Math.max(left, right);
  const minY = Math.min(bottom, top);
  const maxY = Math.max(bottom, top);
  return {
    left: minX / safeW,
    top: (safeH - maxY) / safeH,
    width: Math.max(0, maxX - minX) / safeW,
    height: Math.max(0, maxY - minY) / safeH,
  };
}

/** Projects a normalized display point `[0, 1]` into PDF user-space coordinates respecting `/Rotate` and `/CropBox`. */
export function normalizedPointToPdf(
  pdfium: PdfiumModule,
  page: number,
  pt: AnnotationPoint,
  pageInfo: Pick<PageInfo, "width" | "height">,
): { x: number; y: number } {
  const ext = pdfium as CoordPdfiumModule;
  if (page && typeof ext._FPDF_DeviceToPage === "function") {
    const outPtr = checkedMalloc(pdfium, 16, "d2p out");
    try {
      const ok = ext._FPDF_DeviceToPage(
        page,
        0,
        0,
        DEVICE_COORD_SCALE,
        DEVICE_COORD_SCALE,
        0,
        pt.x * DEVICE_COORD_SCALE,
        pt.y * DEVICE_COORD_SCALE,
        outPtr,
        outPtr + 8,
      );
      if (ok) {
        return {
          x: pdfium.HEAPF64[outPtr >> 3],
          y: pdfium.HEAPF64[(outPtr + 8) >> 3],
        };
      }
    } finally {
      pdfium._free(outPtr);
    }
  }
  return { x: pt.x * pageInfo.width, y: pageInfo.height - pt.y * pageInfo.height };
}

/** Projects a normalized display rect `[0, 1]` into a PDF user-space bounding box respecting `/Rotate` and `/CropBox`. */
export function normalizedRectToPdfBox(
  pdfium: PdfiumModule,
  page: number,
  rect: AnnotationRect,
  pageInfo: Pick<PageInfo, "width" | "height">,
): { left: number; bottom: number; right: number; top: number } {
  const p1 = normalizedPointToPdf(pdfium, page, { x: rect.x, y: rect.y }, pageInfo);
  const p2 = normalizedPointToPdf(
    pdfium,
    page,
    { x: rect.x + rect.width, y: rect.y + rect.height },
    pageInfo,
  );
  return {
    left: Math.min(p1.x, p2.x),
    bottom: Math.min(p1.y, p2.y),
    right: Math.max(p1.x, p2.x),
    top: Math.max(p1.y, p2.y),
  };
}
