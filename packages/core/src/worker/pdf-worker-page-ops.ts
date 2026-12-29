import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { readLayerMetadata } from "../pdf-layer-reader.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { PdfToolObjects } from "../pdf-tool-objects.js";
import {
  listStoreAnnotations,
  remapStoreAnnotationsForDeletePage,
} from "./annotation-store-bridge.js";
import { repairExtractedParentFields } from "./pdf-extract-parents.js";
import { restoreImportedLayers } from "./pdf-import-layers.js";
import { appendMergedAnnotations } from "./pdf-merge-annotations.js";
import { ensureAcroFormInPdf } from "./pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { executeWorkerSaveDocument } from "./pdf-worker-annot.js";
import {
  decryptToPlainBytes,
  finalizeEncryptedMergeBytes,
  pruneDeletedPageForms,
  resolveScrubReEncryptOptions,
  validateSaveOptionCompatibility,
} from "./pdf-worker-save.js";
import { getImportedPdfAnnotations } from "./pdfium-annot-sync.js";
import { collectOutline } from "./pdfium-outline.js";
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfDocumentDeferred,
  savePdfDocument,
} from "./pdfium-page-ops.js";
import { scrubRedactedFieldValues } from "./pdfium-redaction-scrub.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import { withWasmBuffers } from "./wasm-memory.js";
import {
  assertRedactionSecuritySaveDecision,
  hadRuntimeOriginalSignatures,
} from "./worker-redaction-security.js";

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
    let mergedLayers: ReturnType<typeof readLayerMetadata> | undefined;
    const restoreImports = (plain: Uint8Array) => {
      const repaired = repairExtractedParentFields(plain, srcBytes, { minPageIndex: pageCount });
      const linked = deferred.restoreLinks(ensureAcroFormInPdf(repaired));
      const updated = restoreImportedLayers(linked, srcBytes, { offset: pageCount });
      if (updated !== linked) mergedLayers = readLayerMetadata(new PdfToolObjects(updated));
      return updated;
    };
    if (isEncrypted) {
      const reEnc = finalizeEncryptedMergeBytes(
        pdfium,
        docHandle,
        saved,
        preMergeBytes,
        runtime.getPassword(),
        combinedOutlines,
        restoreImports,
      );
      runtime.reloadPdfBytesPreservingState(reEnc);
    } else {
      let merged = restoreImports(saved);
      if (combinedOutlines.length > 0) merged = injectOutlinesIntoPdf(merged, combinedOutlines);
      runtime.reloadPdfBytesPreservingState(merged);
    }
    const info = runtime.refreshDocumentInfo();
    appendMergedAnnotations(runtime, pageCount);
    runtime.markDirty();
    runtime.invalidateSearchIndex();
    return mergedLayers ? { ...info, mergedLayers } : info;
  } catch (err) {
    if (mutated) runtime.reloadPdfBytesPreservingState(preMergeBytes);
    throw err;
  } finally {
    closeSource();
  }
}

function readSourceBytesForExtract(
  runtime: PdfiumRuntime,
  pdfium: import("./pdfium-types.js").PdfiumModule,
  docHandle: number,
): Uint8Array {
  return typeof runtime.readDocBytes === "function"
    ? new Uint8Array(runtime.readDocBytes())
    : new Uint8Array(savePdfDocument(pdfium, docHandle));
}

function resolveExtractEncryption(
  sourceBytes: Uint8Array,
  pwd: string | undefined,
  options?: Pick<import("../save-types.js").SaveDocumentOptions, "encryption" | "removeSecurity">,
): NonNullable<import("../save-types.js").SaveDocumentOptions["encryption"]> | undefined {
  validateSaveOptionCompatibility(options);
  const encState = detectPdfEncryptionState(sourceBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot extract pages: PDF encryption status could not be determined.",
    );
  }
  if (options?.encryption) return options.encryption;
  if (options?.removeSecurity === true || encState === "unencrypted") return undefined;
  return resolveScrubReEncryptOptions(sourceBytes, pwd, undefined);
}

/**
 * Extracts selected pages, refusing corrupted documents, preserving encryption and `/P`
 * permissions for user-password sessions, and scrubbing redacted form values (#1338, #4004).
 */
export function executeWorkerExtractPages(
  runtime: PdfiumRuntime,
  indices: number[],
  redactedFieldNames?: ReadonlySet<string>,
  options?: Pick<import("../save-types.js").SaveDocumentOptions, "encryption" | "removeSecurity">,
) {
  runtime.assertNotCorrupted("extract pages");
  validateSaveOptionCompatibility(options);
  assertRedactionSecuritySaveDecision(runtime, options);
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  const sourceBytes = readSourceBytesForExtract(runtime, pdfium, docHandle);
  const targetEnc = resolveExtractEncryption(sourceBytes, runtime.getPassword(), options);
  const outcome = { omittedLinks: false };
  const rawBuffer = extractPdfPages(pdfium, docHandle, indices, pageCount, undefined, outcome);
  if ((!redactedFieldNames || redactedFieldNames.size === 0) && !targetEnc) {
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
  const plain =
    encState === "encrypted"
      ? decryptToPlainBytes(pdfium, docHandle, rawBytes, runtime.getPassword())
      : rawBytes;
  const scrubbed =
    redactedFieldNames && redactedFieldNames.size > 0
      ? scrubRedactedFieldValues(plain, redactedFieldNames)
      : plain;
  const finalBytes = targetEnc ? encryptPdfBytes(scrubbed, targetEnc).bytes : scrubbed;
  const pdfBytes = finalBytes.buffer.slice(
    finalBytes.byteOffset,
    finalBytes.byteOffset + finalBytes.byteLength,
  ) as ArrayBuffer;
  return { pdfBytes, ...outcome };
}

// Extract from a private saved copy when a selected page has overlay edits.
// Never bake into the open document or mutate its annotation history.
export async function extractCurrentPages(
  runtime: PdfiumRuntime,
  indices: number[],
  redacted: Set<string>,
  current: () => void,
  options?: Pick<import("../save-types.js").SaveDocumentOptions, "encryption" | "removeSecurity">,
) {
  validateSaveOptionCompatibility(options);
  assertRedactionSecuritySaveDecision(runtime, options);
  const docInfo = runtime.requireDoc();
  const sourceBytes = readSourceBytesForExtract(runtime, docInfo.pdfium, docInfo.docHandle);
  const targetEnc = resolveExtractEncryption(sourceBytes, runtime.getPassword(), options);
  const { core, storeHandle } = runtime.requireStore();
  const selected = new Set(indices);
  const tracker = getImportedPdfAnnotations(storeHandle);
  const changed =
    listStoreAnnotations(core, storeHandle).some((a) => selected.has(a.pageIndex)) ||
    tracker?.pagesChanged ||
    (tracker && [...tracker.entries.values()].some((a) => selected.has(a.pageIndex)));
  if (!changed) return executeWorkerExtractPages(runtime, indices, redacted, options);
  const isEncrypted = detectPdfEncryptionState(sourceBytes) === "encrypted";
  const data = await executeWorkerSaveDocument(
    runtime,
    {
      includeAnnotations: true,
      ...(isEncrypted ? { removeSecurity: true } : {}),
      ...(hadRuntimeOriginalSignatures(runtime) ? { allowBreakingSignatures: true } : {}),
    },
    redacted,
    current,
  );
  current();
  const { pdfium, pageCount } = runtime.requireDoc();
  return withWasmBuffers(pdfium, ({ bytes }) => {
    const src = new Uint8Array(data);
    const doc = pdfium._FPDF_LoadMemDocument(bytes(src, "extract snapshot"), src.length, 0);
    if (!doc) throw new VellumError("PAGE_OPERATION_FAILED", "Cannot open extraction snapshot.");
    try {
      const outcome = { omittedLinks: false };
      const rawBuf = extractPdfPages(pdfium, doc, indices, pageCount, src, outcome);
      if (!targetEnc) return { pdfBytes: rawBuf, ...outcome };
      const encBytes = encryptPdfBytes(new Uint8Array(rawBuf), targetEnc).bytes;
      return {
        pdfBytes: encBytes.buffer.slice(
          encBytes.byteOffset,
          encBytes.byteOffset + encBytes.byteLength,
        ) as ArrayBuffer,
        ...outcome,
      };
    } finally {
      pdfium._FPDF_CloseDocument(doc);
    }
  });
}
