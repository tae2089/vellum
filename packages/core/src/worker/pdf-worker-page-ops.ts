import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { remapStoreAnnotationsForDeletePage } from "./annotation-store-bridge.js";
import { repairExtractedParentFields } from "./pdf-extract-parents.js";
import { ensureAcroFormInPdf } from "./pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import {
  decryptToPlainBytes,
  finalizeEncryptedMergeBytes,
  pruneDeletedPageForms,
  resolveScrubReEncryptOptions,
} from "./pdf-worker-save.js";
import { collectOutline } from "./pdfium-outline.js";
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfDocumentDeferred,
  savePdfDocument,
} from "./pdfium-page-ops.js";
import { scrubRedactedFieldValues } from "./pdfium-redaction-scrub.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";

/**
 * Deletes a page and prunes orphaned AcroForm fields (decrypting and re-encrypting
 * when password-protected), rolling back live document bytes on failure (#659, #721).
 */
export function executeWorkerDeletePage(runtime: PdfiumRuntime, pageIndex: number) {
  runtime.assertNotCorrupted("delete page");
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  // Copy out of WASM linear memory so heap growth cannot detach the rollback snapshot (#954).
  const beforeBytes = new Uint8Array(runtime.readDocBytes());
  deletePdfPage(pdfium, docHandle, pageIndex, pageCount);
  try {
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    const pruned = pruneDeletedPageForms(pdfium, docHandle, saved, runtime.getPassword());
    if (pruned) runtime.reloadPdfBytesPreservingState(pruned);
  } catch (err) {
    try {
      runtime.reloadPdfBytesPreservingState(beforeBytes);
    } catch {
      runtime.markCorrupted();
    }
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
  const encState = detectPdfEncryptionState(preMergeBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot merge document: PDF encryption status could not be determined.",
    );
  }
  const isEncrypted = encState === "encrypted";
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
      const reEnc = finalizeEncryptedMergeBytes(
        pdfium,
        docHandle,
        saved,
        preMergeBytes,
        runtime.getPassword(),
        combinedOutlines,
        (plain) =>
          deferred.restoreLinks(
            ensureAcroFormInPdf(
              repairExtractedParentFields(plain, srcBytes, { minPageIndex: pageCount }),
            ),
          ),
      );
      runtime.reloadPdfBytesPreservingState(reEnc);
    } else {
      let merged = repairExtractedParentFields(saved, srcBytes, { minPageIndex: pageCount });
      merged = deferred.restoreLinks(ensureAcroFormInPdf(merged));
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

/**
 * Extracts selected pages, refusing corrupted documents and applying the same redacted
 * form-value scrubbing used on regular and password-removed saves (#1338).
 */
export function executeWorkerExtractPages(
  runtime: PdfiumRuntime,
  indices: number[],
  redactedFieldNames?: ReadonlySet<string>,
) {
  runtime.assertNotCorrupted("extract pages");
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  const outcome = { omittedLinks: false };
  const rawBuffer = extractPdfPages(pdfium, docHandle, indices, pageCount, undefined, outcome);
  if (!redactedFieldNames || redactedFieldNames.size === 0) {
    return { pdfBytes: rawBuffer, ...outcome };
  }
  const rawBytes = new Uint8Array(rawBuffer);
  const encState = detectPdfEncryptionState(rawBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot extract pages: PDF encryption status could not be determined.",
    );
  }
  let finalBytes: Uint8Array;
  if (encState === "encrypted") {
    const pwd = runtime.getPassword();
    const plain = decryptToPlainBytes(pdfium, docHandle, rawBytes, pwd);
    const scrubbed = scrubRedactedFieldValues(plain, redactedFieldNames);
    const reEncryptOpts = resolveScrubReEncryptOptions(rawBytes, pwd, undefined);
    finalBytes = encryptPdfBytes(scrubbed, reEncryptOpts).bytes;
  } else {
    finalBytes = scrubRedactedFieldValues(rawBytes, redactedFieldNames);
  }
  const pdfBytes = finalBytes.buffer.slice(
    finalBytes.byteOffset,
    finalBytes.byteOffset + finalBytes.byteLength,
  ) as ArrayBuffer;
  return { pdfBytes, ...outcome };
}
