import type { RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { verifyRedactionIntegrity } from "../redaction-verify.js";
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

function collectSurvivingDocText(runtime: PdfiumRuntime): string {
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  if (typeof pdfium._FPDFText_LoadPage !== "function") return "";
  let out = "";
  for (let i = 0; i < pages.length; i++) {
    const page = pdfium._FPDF_LoadPage(docHandle, i);
    if (!page) continue;
    try {
      const tp = pdfium._FPDFText_LoadPage(page);
      if (!tp) continue;
      try {
        const count = pdfium._FPDFText_CountChars(tp);
        for (let c = 0; c < count; c++) {
          const cp = pdfium._FPDFText_GetUnicode(tp, c);
          if (cp > 0) out += String.fromCodePoint(cp);
        }
      } finally {
        pdfium._FPDFText_ClosePage(tp);
      }
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }
  return out;
}

function assertNoResidualNonBodyLeaks(
  runtime: PdfiumRuntime,
  cleanedBytes: Uint8Array,
  redactedTokens: ReadonlySet<string>,
): void {
  if (redactedTokens.size === 0 || detectPdfEncryptionState(cleanedBytes) !== "unencrypted") return;
  const survivingAll = collectSurvivingDocText(runtime);
  const exclusive = [...redactedTokens].filter(
    (t) => t.trim().length > 0 && !survivingAll.includes(t.trim()),
  );
  if (exclusive.length === 0) return;
  const check = verifyRedactionIntegrity(cleanedBytes, exclusive);
  if (check.nonBodyLeaks.length === 0 && check.nonBodyUninspected.length === 0) return;
  const locs = [
    ...new Set([
      ...check.nonBodyLeaks.map((l) => l.location),
      ...check.nonBodyUninspected.map((u) => u.location),
    ]),
  ].join(", ");
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Redacted text could not be removed from non-body PDF location(s): ${locs}.`,
  );
}

function runDisplayDataScrubOnSavedBytes(
  runtime: PdfiumRuntime,
  bytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
  redactedAnnotNames: ReadonlySet<string>,
  pruneUnreachable: boolean,
  redactedTokens: ReadonlySet<string>,
): Uint8Array {
  const encState = detectPdfEncryptionState(bytes);
  if (
    redactedFieldNames.size === 0 &&
    redactedAnnotNames.size === 0 &&
    !pruneUnreachable &&
    !(encState === "encrypted" && redactedTokens.size > 0)
  ) {
    return bytes;
  }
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
    const sidePlain = scrubRedactedSideCopies(plain, [...redactedTokens]).bytes;
    const scrubbedPlain = scrubRedactedAnnotDisplayData(sidePlain, {
      redactedFieldNames,
      redactedAnnotNames,
      pruneUnreachable,
    });
    assertNoResidualNonBodyLeaks(runtime, scrubbedPlain.bytes, redactedTokens);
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

function filterSideWarnings(savedBytes: Uint8Array, warnings: readonly string[]): string[] {
  if (detectPdfEncryptionState(savedBytes) !== "encrypted") return [...warnings];
  return warnings.filter(
    (w) => w !== "Encrypted or unparseable PDF detected; side-copy scrub skipped.",
  );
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
      const sideWarnings = filterSideWarnings(saved, side.warnings);
      if (sideWarnings.length > 0) {
        result.warnings = [...(result.warnings ?? []), ...sideWarnings];
      }
      const cleaned = runDisplayDataScrubOnSavedBytes(
        runtime,
        side.bytes,
        redactedFieldNames,
        redactedAnnotNames,
        removedAnnotCount > 0,
        redactedTokens,
      );
      if (cleaned !== saved) runtime.reloadPdfBytesPreservingState(cleaned);
      assertNoResidualNonBodyLeaks(runtime, cleaned, redactedTokens);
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
