import { VellumError } from "../errors.js";
import type { ByteRangeSegment } from "../progressive-pdf-loader.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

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

// biome-ignore lint/style/useNamingConvention: External Emscripten heap view
type AvailModule = PdfiumModule & Partial<PdfiumAvailBindings> & { HEAPU32?: Uint32Array };

// These resources outlive a single WASM call. Register each successful acquisition
// immediately so a failed open and a normal close share the same release path.
class AvailResources {
  private readonly releases: Array<() => void> = [];

  constructor(private readonly pdfium: AvailModule) {}

  callback(fn: (...args: number[]) => number, signature: string): number {
    const index = this.pdfium.addFunction(fn, signature);
    if (!index) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        "Could not register a PDF availability callback.",
      );
    }
    this.releases.push(() => this.pdfium.removeFunction(index));
    return index;
  }

  allocate(size: number, label: string): number {
    const ptr = checkedMalloc(this.pdfium, size, label);
    this.releases.push(() => this.pdfium._free(ptr));
    return ptr;
  }

  create(fileAvailPtr: number, fileAccessPtr: number): number {
    const handle = this.pdfium._FPDFAvail_Create?.(fileAvailPtr, fileAccessPtr);
    if (!handle) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        "Could not create the PDF availability handle.",
      );
    }
    this.releases.push(() => this.pdfium._FPDFAvail_Destroy?.(handle));
    return handle;
  }

  destroy(options?: { preserveSetupError: boolean }): void {
    let failure: unknown;
    for (const release of this.releases.splice(0).reverse()) {
      try {
        release();
      } catch (cause) {
        failure ??= cause;
      }
    }
    if (failure && !options?.preserveSetupError) throw failure;
  }
}

/**
 * Binds PDFium's `FX_FILEAVAIL`, `FPDF_FILEACCESS`, and `FX_DOWNLOADHINTS` C structs
 * inside the Dedicated Web Worker so missing byte ranges are queued for async HTTP 206 fetches.
 */
export function createPdfiumAvailSession(
  pdfium: AvailModule,
  source: PdfiumAvailSource,
): PdfiumAvailSession | null {
  if (
    !pdfium.addFunction ||
    !pdfium.removeFunction ||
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

  const resources = new AvailResources(pdfium);
  try {
    return bindAvailability(pdfium, source, resources);
  } catch (cause) {
    resources.destroy({ preserveSetupError: true });
    if (cause instanceof VellumError) throw cause;
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Could not initialize PDF availability.", {
      cause,
    });
  }
}

function bindAvailability(
  pdfium: AvailModule,
  source: PdfiumAvailSource,
  resources: AvailResources,
): PdfiumAvailSession {
  const pendingSegments: ByteRangeSegment[] = [];
  const isDataAvailFn = resources.callback((_selfPtr: number, offset: number, size: number) => {
    return source.isRangeAvailable(offset >>> 0, size >>> 0) ? PDF_DATA_AVAIL : PDF_DATA_NOTAVAIL;
  }, "iiii");

  const getBlockFn = resources.callback(
    (_param: number, position: number, bufPtr: number, size: number) => {
      const pos = position >>> 0;
      const len = size >>> 0;
      const slice = source.readCachedSlice(pos, len);
      if (!slice || slice.byteLength < len) {
        pendingSegments.push({ start: pos, end: pos + len });
        return 0;
      }
      pdfium.HEAPU8.set(slice, bufPtr >>> 0);
      return 1;
    },
    "iiiii",
  );

  const addSegmentFn = resources.callback((_selfPtr: number, offset: number, size: number) => {
    const off = offset >>> 0;
    const len = size >>> 0;
    if (len > 0) {
      pendingSegments.push({ start: off, end: off + len });
    }
    return 0;
  }, "viii");

  const fileAvailPtr = resources.allocate(8, "FX_FILEAVAIL");
  const fileAccessPtr = resources.allocate(12, "FPDF_FILEACCESS");
  const hintsPtr = resources.allocate(8, "FX_DOWNLOADHINTS");

  pdfium.HEAP32[fileAvailPtr >> 2] = 1;
  pdfium.HEAP32[(fileAvailPtr + 4) >> 2] = isDataAvailFn;

  if (pdfium.HEAPU32) {
    pdfium.HEAPU32[fileAccessPtr >>> 2] = source.fileLength >>> 0;
  } else {
    new DataView(pdfium.HEAPU8.buffer, pdfium.HEAPU8.byteOffset + fileAccessPtr, 4).setUint32(
      0,
      source.fileLength >>> 0,
      true,
    );
  }
  pdfium.HEAP32[(fileAccessPtr + 4) >> 2] = getBlockFn;
  pdfium.HEAP32[(fileAccessPtr + 8) >> 2] = 0;

  pdfium.HEAP32[hintsPtr >> 2] = 1;
  pdfium.HEAP32[(hintsPtr + 4) >> 2] = addSegmentFn;

  const availHandle = resources.create(fileAvailPtr, fileAccessPtr);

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
    destroy: () => resources.destroy(),
  };
}
