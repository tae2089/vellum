import type { ByteRangeSegment } from "../progressive-pdf-loader.js";
import type { PdfiumModule } from "./pdfium-types.js";

const PDF_DATA_AVAIL = 1;
const PDF_DATA_NOTAVAIL = 0;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PdfiumAvailBindings {
  _FPDFAvail_Create(fileAvailPtr: number, fileAccessPtr: number): number;
  _FPDFAvail_Destroy(availHandle: number): void;
  _FPDFAvail_IsDocAvail(availHandle: number, hintsPtr: number): number;
  _FPDFAvail_GetDocument(availHandle: number, passwordPtr: number): number;
  _FPDFAvail_IsPageAvail(availHandle: number, pageIndex: number, hintsPtr: number): number;
  _FPDFAvail_IsLinearized(availHandle: number): number;
  _FPDFAvail_GetFirstPageNum(docHandle: number): number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export interface PdfiumAvailSource {
  fileLength: number;
  isRangeAvailable(offset: number, size: number): boolean;
  readCachedSlice(offset: number, size: number): Uint8Array | null;
}

export interface PdfiumAvailSession {
  readonly availHandle: number;
  isLinearized(): boolean;
  checkDocAvail(): boolean;
  checkPageAvail(pageIndex: number): boolean;
  getDocument(passwordPtr?: number): number;
  getFirstPageNum(docHandle: number): number;
  drainRequestedSegments(): ByteRangeSegment[];
  destroy(): void;
}

/**
 * Binds PDFium's `FX_FILEAVAIL`, `FPDF_FILEACCESS`, and `FX_DOWNLOADHINTS` C structs
 * inside the Dedicated Web Worker so missing byte ranges are queued for async HTTP 206 fetches.
 */
export function createPdfiumAvailSession(
  pdfium: PdfiumModule & Partial<PdfiumAvailBindings>,
  source: PdfiumAvailSource,
): PdfiumAvailSession | null {
  if (
    !pdfium._FPDFAvail_Create ||
    !pdfium._FPDFAvail_Destroy ||
    !pdfium._FPDFAvail_IsDocAvail ||
    !pdfium._FPDFAvail_IsPageAvail ||
    !pdfium._FPDFAvail_GetDocument ||
    !pdfium._FPDFAvail_IsLinearized ||
    !pdfium._FPDFAvail_GetFirstPageNum
  ) {
    return null;
  }

  const pendingSegments: ByteRangeSegment[] = [];
  const isDataAvailFn = pdfium.addFunction((_selfPtr: number, offset: number, size: number) => {
    return source.isRangeAvailable(offset, size) ? PDF_DATA_AVAIL : PDF_DATA_NOTAVAIL;
  }, "iiii");

  const getBlockFn = pdfium.addFunction(
    (_param: number, position: number, bufPtr: number, size: number) => {
      const slice = source.readCachedSlice(position, size);
      if (!slice || slice.byteLength < size) {
        pendingSegments.push({ start: position, end: position + size });
        return 0;
      }
      pdfium.HEAPU8.set(slice, bufPtr);
      return 1;
    },
    "iiiii",
  );

  const addSegmentFn = pdfium.addFunction((_selfPtr: number, offset: number, size: number) => {
    if (size > 0) {
      pendingSegments.push({ start: offset, end: offset + size });
    }
    return 0;
  }, "viii");

  const fileAvailPtr = pdfium._malloc(8);
  const fileAccessPtr = pdfium._malloc(12);
  const hintsPtr = pdfium._malloc(8);

  pdfium.HEAP32[fileAvailPtr >> 2] = 1;
  pdfium.HEAP32[(fileAvailPtr + 4) >> 2] = isDataAvailFn;

  pdfium.HEAP32[fileAccessPtr >> 2] = source.fileLength;
  pdfium.HEAP32[(fileAccessPtr + 4) >> 2] = getBlockFn;
  pdfium.HEAP32[(fileAccessPtr + 8) >> 2] = 0;

  pdfium.HEAP32[hintsPtr >> 2] = 1;
  pdfium.HEAP32[(hintsPtr + 4) >> 2] = addSegmentFn;

  const availHandle = pdfium._FPDFAvail_Create(fileAvailPtr, fileAccessPtr);
  let destroyed = false;

  return {
    availHandle,
    isLinearized: () => (pdfium._FPDFAvail_IsLinearized?.(availHandle) ?? 0) === 1,
    checkDocAvail: () =>
      (pdfium._FPDFAvail_IsDocAvail?.(availHandle, hintsPtr) ?? 0) === PDF_DATA_AVAIL,
    checkPageAvail: (pageIndex: number) =>
      (pdfium._FPDFAvail_IsPageAvail?.(availHandle, pageIndex, hintsPtr) ?? 0) === PDF_DATA_AVAIL,
    getDocument: (passwordPtr = 0) =>
      pdfium._FPDFAvail_GetDocument?.(availHandle, passwordPtr) ?? 0,
    getFirstPageNum: (docHandle: number) => pdfium._FPDFAvail_GetFirstPageNum?.(docHandle) ?? 0,
    drainRequestedSegments: () => pendingSegments.splice(0, pendingSegments.length),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (availHandle) {
        pdfium._FPDFAvail_Destroy?.(availHandle);
      }
      pdfium._free(hintsPtr);
      pdfium._free(fileAccessPtr);
      pdfium._free(fileAvailPtr);
      pdfium.removeFunction(addSegmentFn);
      pdfium.removeFunction(getBlockFn);
      pdfium.removeFunction(isDataAvailFn);
    },
  };
}
