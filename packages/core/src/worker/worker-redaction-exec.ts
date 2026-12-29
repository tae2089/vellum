import type { RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import {
  clearStoreHistoryJournal,
  cloneStoreHistorySnapshot,
  restoreStoreHistorySnapshot,
  scrubStoreAnnotationsForRedactions,
} from "./annotation-history-scrub.js";
import { captureLiveDocSnapshot, restoreLiveDocSnapshot } from "./edit-rollback.js";
import { scrubRedactedAnnotDisplayData } from "./pdf-annot-redact-scrub.js";
import { decryptToPlainBytes, resolveScrubReEncryptOptions } from "./pdf-worker-save.js";
import {
  cloneImportedPdfAnnotations,
  migrateImportedPdfAnnotations,
  restoreImportedPdfAnnotations,
} from "./pdfium-annot-sync.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import { applyPdfRedactions } from "./pdfium-redaction.js";
import { withRedactedAnnotNameCollector } from "./pdfium-redaction-annot.js";
import { scrubRedactedSideCopies } from "./pdfium-redaction-metadata.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";

function runDisplayDataScrubOnSavedBytes(
  runtime: PdfiumRuntime,
  bytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
  redactedAnnotNames: ReadonlySet<string>,
  pruneUnreachable: boolean,
): Uint8Array {
  if (redactedFieldNames.size === 0 && redactedAnnotNames.size === 0 && !pruneUnreachable) {
    return bytes;
  }
  const encState = detectPdfEncryptionState(bytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot verify annotation redaction cleanup: PDF encryption status could not be determined.",
    );
  }
  if (encState === "encrypted") {
    const { pdfium, docHandle } = runtime.requireDoc();
    const pwd = runtime.getPassword();
    const reEncryptOpts = resolveScrubReEncryptOptions(bytes, pwd, undefined);
    const plain = decryptToPlainBytes(pdfium, docHandle, bytes, pwd);
    const scrubbedPlain = scrubRedactedAnnotDisplayData(plain, {
      redactedFieldNames,
      redactedAnnotNames,
      pruneUnreachable,
    });
    if (scrubbedPlain.bytes === plain) return bytes;
    return encryptPdfBytes(scrubbedPlain.bytes, reEncryptOpts).bytes;
  }
  return scrubRedactedAnnotDisplayData(bytes, {
    redactedFieldNames,
    redactedAnnotNames,
    pruneUnreachable,
  }).bytes;
}

export interface WorkerRedactionContext {
  runtime: PdfiumRuntime;
  redactedFieldNames: Set<string>;
  redactedAnnotNames: Set<string>;
  onAnnotationsChanged: () => void;
}

function captureStoreRollbackState(runtime: PdfiumRuntime) {
  try {
    const store = runtime.requireStore();
    return {
      coreRef: store.core,
      oldStoreHandle: store.storeHandle,
      beforeJournal: cloneStoreHistorySnapshot(store.storeHandle),
      beforeTracker: cloneImportedPdfAnnotations(store.storeHandle),
    };
  } catch {
    return { coreRef: null, oldStoreHandle: 0, beforeJournal: null, beforeTracker: null };
  }
}

function rollbackStoreState(
  runtime: PdfiumRuntime,
  storeState: ReturnType<typeof captureStoreRollbackState>,
  swappedStoreHandle: number,
): void {
  const { coreRef, oldStoreHandle, beforeJournal, beforeTracker } = storeState;
  if (swappedStoreHandle && coreRef && oldStoreHandle) {
    runtime.replaceStoreHandle(oldStoreHandle);
    restoreStoreHistorySnapshot(oldStoreHandle, beforeJournal);
    restoreImportedPdfAnnotations(oldStoreHandle, beforeTracker);
    clearStoreHistoryJournal(swappedStoreHandle);
    restoreImportedPdfAnnotations(swappedStoreHandle, null);
    coreRef._vellum_rs_store_destroy(swappedStoreHandle);
    return;
  }
  if (oldStoreHandle) {
    restoreStoreHistorySnapshot(oldStoreHandle, beforeJournal);
    restoreImportedPdfAnnotations(oldStoreHandle, beforeTracker);
  }
}

/**
 * Executes PDF redaction atomically across PDF content objects, annotation/form-field
 * display data (`/AP`, `/MK`, `/RC`, `/Popup`, `/IRT`, orphan streams), AND viewer-added/
 * imported annotations + undo/redo edit history, rolling back to the exact live pre-redaction
 * state on any failure and blocking saves if rollback itself fails (#1335, #1558, #1589).
 */
export function executeWorkerRedactionsAtomic(
  ctx: WorkerRedactionContext,
  regions: RedactionRegion[],
): RedactionResult {
  const { runtime, redactedFieldNames, redactedAnnotNames, onAnnotationsChanged } = ctx;
  runtime.assertNotCorrupted("apply redactions");
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  const beforeBytes = captureLiveDocSnapshot(runtime);
  const beforeFields = new Set(redactedFieldNames);
  const beforeAnnotNames = new Set(redactedAnnotNames);
  const storeState = captureStoreRollbackState(runtime);

  let swappedStoreHandle = 0;
  try {
    const redactedTokens = new Set<string>();
    const newlyRedactedAnnotNames = new Set<string>();
    const { result, removedAnnotCount } = withRedactedAnnotNameCollector(
      newlyRedactedAnnotNames,
      () =>
        applyPdfRedactions(
          pdfium,
          docHandle,
          pages,
          regions,
          redactedFieldNames,
          beforeBytes,
          redactedTokens,
          { core: runtime.getCore() ?? undefined },
        ),
    );
    for (const nm of newlyRedactedAnnotNames) redactedAnnotNames.add(nm);

    // Scrub viewer-added / imported annotations and edit history before committing (#1589).
    if (storeState.coreRef && storeState.oldStoreHandle && regions.length > 0) {
      const storeScrub = scrubStoreAnnotationsForRedactions(
        storeState.coreRef,
        storeState.oldStoreHandle,
        regions,
        newlyRedactedAnnotNames,
      );
      if (storeScrub.newStoreHandle) {
        swappedStoreHandle = storeScrub.newStoreHandle;
        migrateImportedPdfAnnotations(
          storeState.oldStoreHandle,
          swappedStoreHandle,
          storeScrub.maskedIds,
        );
        runtime.replaceStoreHandle(swappedStoreHandle);
        result.removedObjects += storeScrub.removedCurrentCount;
        result.pagesModified = Math.max(
          result.pagesModified,
          new Set(regions.map((r) => r.pageIndex)).size,
        );
        result.appliedRegions = Math.max(result.appliedRegions, regions.length);
        onAnnotationsChanged();
      }
    }

    if (result.pagesModified > 0) {
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      const side = scrubRedactedSideCopies(saved, [...redactedTokens]);
      if (side.warnings.length > 0) {
        result.warnings = [...(result.warnings ?? []), ...side.warnings];
      }
      const cleaned = runDisplayDataScrubOnSavedBytes(
        runtime,
        side.bytes,
        redactedFieldNames,
        redactedAnnotNames,
        removedAnnotCount > 0,
      );
      if (cleaned !== saved) runtime.reloadPdfBytesPreservingState(cleaned);
      runtime.markDirty();
      runtime.invalidateSearchIndex(regions.map((region) => region.pageIndex));
    }

    if (swappedStoreHandle && storeState.coreRef && storeState.oldStoreHandle) {
      clearStoreHistoryJournal(storeState.oldStoreHandle);
      storeState.coreRef._vellum_rs_store_destroy(storeState.oldStoreHandle);
    }
    return result;
  } catch (err) {
    redactedFieldNames.clear();
    for (const f of beforeFields) redactedFieldNames.add(f);
    redactedAnnotNames.clear();
    for (const nm of beforeAnnotNames) redactedAnnotNames.add(nm);
    rollbackStoreState(runtime, storeState, swappedStoreHandle);
    restoreLiveDocSnapshot(runtime, beforeBytes, "Redaction", err);
  }
}
