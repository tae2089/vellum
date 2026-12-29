import { VellumError } from "../errors.js";
import type { OutlineItem } from "../types.js";
import { repairExtractedParentFields } from "./pdf-extract-parents.js";
import { restoreImportedLayers } from "./pdf-import-layers.js";
import { restoreImportedLinks } from "./pdf-import-links.js";
import {
  ensureAcroFormInPdf,
  offsetOutlineItems,
  remapOutlineForExtractedPages,
} from "./pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { restorePageInfo } from "./pdf-page-info.js";
import {
  clearDocPendingPostSaveScrub,
  maybeScrubSavedRedactedAnnots,
} from "./pdf-redact-save-hook.js";
import { maybeScrubSavedPagesResources } from "./pdf-type3-classic-rebuild.js";
import { collectOutline } from "./pdfium-outline.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { forgetPageOrder, markUserUnits } from "./pdfium-user-unit.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_NO_INCREMENTAL = 2;
export const FPDF_REMOVE_SECURITY = 3;

function assertValidPageIndex(pageIndex: number, pageCount: number): void {
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
    throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
      details: { pageIndex },
    });
  }
}

export function deletePdfPage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  pageCount: number,
): void {
  assertValidPageIndex(pageIndex, pageCount);
  if (pageCount <= 1) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot delete the last remaining page.");
  }
  pdfium._FPDFPage_Delete(docHandle, pageIndex);
  forgetPageOrder(pdfium, docHandle);
}

export function rotatePdfPage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  deltaDegrees: 90 | 180 | 270,
  pageCount: number,
): void {
  assertValidPageIndex(pageIndex, pageCount);
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Failed to load page ${pageIndex + 1}.`, {
      details: { pageIndex },
    });
  }
  try {
    const current = pdfium._FPDFPage_GetRotation(page);
    const next = (current + deltaDegrees / 90) & 3;
    pdfium._FPDFPage_SetRotation(page, next);
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}

export function movePdfPage(
  pdfium: PdfiumModule,
  docHandle: number,
  fromIndex: number,
  toIndex: number,
  pageCount: number,
): void {
  assertValidPageIndex(fromIndex, pageCount);
  assertValidPageIndex(toIndex, pageCount);
  if (fromIndex === toIndex) {
    return;
  }
  const idxPtr = checkedMalloc(pdfium, 4, "move page index");
  try {
    pdfium.HEAP32[idxPtr >> 2] = fromIndex;
    forgetPageOrder(pdfium, docHandle);
    const ok = pdfium._FPDF_MovePages(docHandle, idxPtr, 1, toIndex);
    if (!ok) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to move page ${fromIndex + 1} to ${toIndex + 1}.`,
        { details: { fromIndex, toIndex } },
      );
    }
  } finally {
    pdfium._free(idxPtr);
  }
}

export interface DeferredMergeResult {
  outlines: OutlineItem[];
  restoreLinks: (result: Uint8Array) => Uint8Array;
  closeSource: () => void;
}

/**
 * Imports pages from `srcBytes` into `docHandle` while keeping the source PDFium document
 * and its backing buffer alive until the caller finishes saving and reloading `docHandle`
 * (`closeSource()`), preventing use-after-free crashes on hierarchical/radio form fields (#717).
 */
export function mergePdfDocumentDeferred(
  pdfium: PdfiumModule,
  docHandle: number,
  srcBytes: Uint8Array,
  pageCount: number,
): DeferredMergeResult {
  if (srcBytes.byteLength === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Cannot merge an empty PDF file.");
  }
  const srcPtr = checkedMalloc(pdfium, srcBytes.byteLength, "merge PDF bytes");
  let srcDoc = 0;
  let closed = false;
  const closeSource = () => {
    if (closed) return;
    closed = true;
    if (srcDoc) {
      pdfium._FPDF_CloseDocument(srcDoc);
      srcDoc = 0;
    }
    pdfium._free(srcPtr);
  };
  try {
    pdfium.HEAPU8.set(srcBytes, srcPtr);
    srcDoc = pdfium._FPDF_LoadMemDocument(srcPtr, srcBytes.byteLength, 0);
    if (!srcDoc) {
      const lastErr = pdfium._FPDF_GetLastError();
      if (lastErr === 4) {
        throw new VellumError(
          "INVALID_PASSWORD",
          "Source PDF is password-protected and requires a password to merge.",
        );
      }
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Failed to open source PDF for merge.");
    }
    const firstBookmark =
      typeof pdfium._FPDFBookmark_GetFirstChild === "function"
        ? pdfium._FPDFBookmark_GetFirstChild(srcDoc, 0)
        : 0;
    const srcOutlines = firstBookmark ? collectOutline(pdfium, srcDoc, firstBookmark) : [];
    const ok = pdfium._FPDF_ImportPages(docHandle, srcDoc, 0, pageCount);
    if (!ok) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Failed to import pages into document.");
    }
    return {
      outlines: offsetOutlineItems(srcOutlines, pageCount),
      restoreLinks: (result) => restoreImportedLinks(result, pdfium, srcDoc, { offset: pageCount }),
      closeSource,
    };
  } catch (err) {
    closeSource();
    throw err;
  }
}

export function mergePdfDocument(
  pdfium: PdfiumModule,
  docHandle: number,
  srcBytes: Uint8Array,
  pageCount: number,
): OutlineItem[] {
  const result = mergePdfDocumentDeferred(pdfium, docHandle, srcBytes, pageCount);
  try {
    return result.outlines;
  } finally {
    result.closeSource();
  }
}

export function extractPdfPages(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndices: number[],
  pageCount: number,
  srcBytes?: Uint8Array,
  outcome?: { omittedLinks: boolean },
): ArrayBuffer {
  if (pageIndices.length === 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", "No pages selected for extraction.");
  }
  for (const idx of pageIndices) {
    assertValidPageIndex(idx, pageCount);
  }
  const firstBookmark =
    typeof pdfium._FPDFBookmark_GetFirstChild === "function"
      ? pdfium._FPDFBookmark_GetFirstChild(docHandle, 0)
      : 0;
  const srcOutlines = firstBookmark ? collectOutline(pdfium, docHandle, firstBookmark) : [];
  const destDoc = pdfium._FPDF_CreateNewDocument();
  if (!destDoc) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Failed to create target PDF for extraction.");
  }
  let idxPtr = 0;
  try {
    idxPtr = checkedMalloc(pdfium, pageIndices.length * 4, "extract page indices");
    const base = idxPtr >> 2;
    for (let i = 0; i < pageIndices.length; i++) {
      pdfium.HEAP32[base + i] = pageIndices[i];
    }
    const ok = pdfium._FPDF_ImportPagesByIndex(destDoc, docHandle, idxPtr, pageIndices.length, 0);
    if (!ok) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Failed to extract selected pages.");
    }
    let bytes: Uint8Array = new Uint8Array(savePdfDocument(pdfium, destDoc));
    const sourceForParents = srcBytes ?? new Uint8Array(savePdfDocument(pdfium, docHandle));
    bytes = repairExtractedParentFields(bytes, sourceForParents);
    bytes = ensureAcroFormInPdf(bytes);
    bytes = restoreImportedLinks(bytes, pdfium, docHandle, { selection: pageIndices }, outcome);
    const remapped = remapOutlineForExtractedPages(srcOutlines, pageIndices);
    if (remapped.length > 0) bytes = injectOutlinesIntoPdf(bytes, remapped);
    bytes = restorePageInfo(bytes, sourceForParents);
    bytes = restoreImportedLayers(bytes, sourceForParents, { selection: pageIndices });
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  } finally {
    if (idxPtr) pdfium._free(idxPtr);
    pdfium._FPDF_CloseDocument(destDoc);
  }
}

export function savePdfDocument(
  pdfium: PdfiumModule,
  docHandle: number,
  flags = FPDF_NO_INCREMENTAL,
): ArrayBuffer {
  let buf = new Uint8Array(65_536);
  let offset = 0;
  const cbPtr = pdfium.addFunction((_pThis: number, pData: number, size: number) => {
    if (size > 0) {
      const needed = offset + size;
      if (needed > buf.byteLength) {
        let nextCap = buf.byteLength * 2;
        while (nextCap < needed) nextCap *= 2;
        const grown = new Uint8Array(nextCap);
        grown.set(buf.subarray(0, offset));
        buf = grown;
      }
      buf.set(pdfium.HEAPU8.subarray(pData, pData + size), offset);
      offset = needed;
    }
    return 1;
  }, "iiii");
  let structPtr = 0;
  try {
    structPtr = checkedMalloc(pdfium, 8, "PDF file write struct");
    const base = structPtr >> 2;
    pdfium.HEAP32[base] = 1;
    pdfium.HEAP32[base + 1] = cbPtr;
    const ok = pdfium._FPDF_SaveAsCopy(docHandle, structPtr, flags);
    if (!ok) {
      throw new VellumError("PAGE_OPERATION_FAILED", "PDFium failed to save document copy.");
    }
  } finally {
    if (structPtr) pdfium._free(structPtr);
    pdfium.removeFunction(cbPtr);
  }

  const afterPages = maybeScrubSavedPagesResources(pdfium, docHandle, buf.slice(0, offset).buffer);
  return maybeScrubSavedRedactedAnnots(pdfium, docHandle, afterPages);
}

/** Allocates and loads PDF bytes into PDFium, mapping error code 4 to `INVALID_PASSWORD` (#471). */
export function loadPdfBytesHandle(
  pdfium: PdfiumModule,
  bytes: Uint8Array,
  password?: string,
  reloadOnly = false,
): { docHandle: number; dataPtr: number } {
  const dataPtr = checkedMalloc(
    pdfium,
    bytes.byteLength,
    reloadOnly ? "PDF reload" : "PDF document",
  );
  let passPtr = 0;
  let docHandle = 0;
  try {
    pdfium.HEAPU8.set(bytes, dataPtr);
    if (password) passPtr = allocUtf8Checked(pdfium, password, "PDF password");
    docHandle = pdfium._FPDF_LoadMemDocument(dataPtr, bytes.byteLength, passPtr);
    if (!docHandle) {
      const lastErr = pdfium._FPDF_GetLastError();
      if (reloadOnly) {
        throw new VellumError("PAGE_OPERATION_FAILED", "Failed to reload updated PDF bytes.");
      }
      if (lastErr === 4) {
        throw new VellumError("INVALID_PASSWORD", "PDF document requires a valid password.");
      }
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `PDFium failed to open PDF document (error code ${lastErr}).`,
      );
    }
    markUserUnits(pdfium, docHandle, bytes);
    clearDocPendingPostSaveScrub(pdfium, docHandle);
    return { docHandle, dataPtr };
  } finally {
    if (passPtr) pdfium._free(passPtr);
    if (!docHandle) pdfium._free(dataPtr);
  }
}
