import { hasTrailerEncryptEntry } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { remapStoreAnnotationsForDeletePage } from "./annotation-store-bridge.js";
import { repairExtractedParentFields } from "./pdf-extract-parents.js";
import { ensureAcroFormInPdf } from "./pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { finalizeEncryptedMergeBytes, pruneDeletedPageForms } from "./pdf-worker-save.js";
import { collectOutline } from "./pdfium-outline.js";
import { deletePdfPage, mergePdfDocumentDeferred, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";

/**
 * Deletes a page and prunes orphaned AcroForm fields (decrypting and re-encrypting
 * when password-protected), rolling back live document bytes on failure (#659, #721).
 */
export function executeWorkerDeletePage(runtime: PdfiumRuntime, pageIndex: number) {
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  const beforeBytes = runtime.readDocBytes();
  deletePdfPage(pdfium, docHandle, pageIndex, pageCount);
  try {
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    const pruned = pruneDeletedPageForms(pdfium, docHandle, saved, runtime.getPassword());
    if (pruned) runtime.reloadPdfBytesPreservingState(pruned);
  } catch (err) {
    runtime.reloadPdfBytesPreservingState(beforeBytes);
    throw err;
  }
  runtime.markDirty();
  const { core, storeHandle } = runtime.requireStore();
  remapStoreAnnotationsForDeletePage(core, storeHandle, pageIndex);
  runtime.invalidateSearchIndex();
  return runtime.refreshDocumentInfo();
}

/**
 * Merges `bytes` into the live document while keeping the source PDFium document alive
 * until after saving and reloading, preventing use-after-free crashes on hierarchical
 * AcroForm fields and radio groups (#651, #681, #704, #717, #722, #723).
 */
export function executeWorkerMergeDocument(runtime: PdfiumRuntime, bytes: ArrayBuffer) {
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  const preMergeBytes = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const isEncrypted = hasTrailerEncryptEntry(decodeRawLatin1(preMergeBytes));
  let mutated = false;
  let closeSource = () => {};
  try {
    const firstBm = pdfium._FPDFBookmark_GetFirstChild(docHandle, 0);
    const destOutlines = firstBm ? collectOutline(pdfium, docHandle, firstBm) : [];
    const srcBytes = new Uint8Array(bytes);
    const deferred = mergePdfDocumentDeferred(pdfium, docHandle, srcBytes, pageCount);
    closeSource = deferred.closeSource;
    mutated = true;
    const combinedOutlines = [...destOutlines, ...deferred.outlines];
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    if (isEncrypted) {
      if (combinedOutlines.length > 0) {
        const reEnc = finalizeEncryptedMergeBytes(
          pdfium,
          docHandle,
          saved,
          preMergeBytes,
          runtime.getPassword(),
          combinedOutlines,
          ensureAcroFormInPdf,
        );
        runtime.reloadPdfBytesPreservingState(reEnc);
      } else {
        runtime.reloadPdfBytesPreservingState(saved);
      }
    } else {
      let merged = repairExtractedParentFields(saved, srcBytes, { minPageIndex: pageCount });
      merged = ensureAcroFormInPdf(merged);
      if (combinedOutlines.length > 0) merged = injectOutlinesIntoPdf(merged, combinedOutlines);
      runtime.reloadPdfBytesPreservingState(merged);
    }
    runtime.markDirty();
    runtime.invalidateSearchIndex();
    return runtime.refreshDocumentInfo();
  } catch (err) {
    if (mutated) runtime.reloadPdfBytesPreservingState(preMergeBytes);
    throw err;
  } finally {
    closeSource();
  }
}
