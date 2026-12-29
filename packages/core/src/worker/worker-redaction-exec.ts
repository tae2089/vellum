import type {
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionResult,
} from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import type { RedactionIntegrityReport } from "../redaction-verify.js";
import {
  clearStoreHistoryJournal,
  cloneStoreHistorySnapshot,
  restoreStoreHistorySnapshot,
  scrubStoreAnnotationsForRedactions,
} from "./annotation-history-scrub.js";
import { captureLiveDocSnapshot, restoreLiveDocSnapshot } from "./edit-rollback.js";
import { scrubAndVerifyPostRedaction } from "./pdf-redact-post-wasm-bridge.js";
import { withoutPostSaveAnnotScrub } from "./pdf-redact-save-hook.js";
import { decryptToPlainBytes, resolveScrubReEncryptOptions } from "./pdf-worker-save.js";
import {
  cloneImportedPdfAnnotations,
  migrateImportedPdfAnnotations,
  restoreImportedPdfAnnotations,
} from "./pdfium-annot-sync.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import { applyPdfRedactions } from "./pdfium-redaction.js";
import { withRedactedAnnotNameCollector } from "./pdfium-redaction-annot.js";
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

function assertNoNonBodyReportLeaks(
  check: RedactionIntegrityReport | undefined,
  preserveMetadata: boolean,
): void {
  if (!check) return;
  const shouldIgnore = (location: string): boolean =>
    location === "bookmarks (/Outlines)" ||
    (preserveMetadata && (location === "document /Info" || location === "XMP /Metadata"));
  const leaks = check.nonBodyLeaks.filter((l) => !shouldIgnore(l.location));
  const uninspected = check.nonBodyUninspected.filter((u) => !shouldIgnore(u.location));
  if (leaks.length === 0 && uninspected.length === 0) return;
  const locs = [
    ...new Set([...leaks.map((l) => l.location), ...uninspected.map((u) => u.location)]),
  ].join(", ");
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Redacted text could not be removed from non-body PDF location(s): ${locs}.`,
  );
}

function computeExclusiveRedactedTokens(
  runtime: PdfiumRuntime,
  redactedTokens: ReadonlySet<string>,
): string[] {
  if (redactedTokens.size === 0) return [];
  const survivingAll = collectSurvivingDocText(runtime);
  return [...redactedTokens].filter((t) => t.trim().length > 0 && !survivingAll.includes(t.trim()));
}

function runPostRedactSinglePass(
  runtime: PdfiumRuntime,
  savedBytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
  redactedAnnotNames: ReadonlySet<string>,
  pruneUnreachable: boolean,
  redactedTokens: ReadonlySet<string>,
  preserveMetadata: boolean,
): { bytes: Uint8Array; warnings: string[] } {
  const core = runtime.getCore() ?? undefined;
  const encState = detectPdfEncryptionState(savedBytes);
  const scrubAnnots =
    pruneUnreachable || redactedFieldNames.size > 0 || redactedAnnotNames.size > 0;
  const exclusive =
    encState === "encrypted" || encState === "unencrypted"
      ? computeExclusiveRedactedTokens(runtime, redactedTokens)
      : [];

  if (encState === "unknown" && scrubAnnots) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot verify annotation redaction cleanup: PDF encryption status could not be determined.",
    );
  }
  if (encState === "encrypted") {
    if (preserveMetadata && !scrubAnnots && redactedTokens.size === 0) {
      return {
        bytes: savedBytes,
        warnings: [
          "Document metadata (/Info, XMP /Metadata) was preserved and may still contain redacted information.",
        ],
      };
    }
    const { pdfium, docHandle } = runtime.requireDoc();
    const pwd = runtime.getPassword();
    const reEncryptOpts = resolveScrubReEncryptOptions(savedBytes, pwd, undefined);
    const plain = decryptToPlainBytes(pdfium, docHandle, savedBytes, pwd);
    const res = scrubAndVerifyPostRedaction(
      plain,
      {
        scrubSideCopies: true,
        preserveMetadata,
        redactedTokens: [...redactedTokens],
        scrubAnnots,
        redactedFieldNames: [...redactedFieldNames],
        redactedAnnotNames: [...redactedAnnotNames],
        pruneUnreachableAnnots: pruneUnreachable,
        verifyIntegrity: exclusive.length > 0,
        verifyTerms: exclusive,
      },
      core,
    );
    assertNoNonBodyReportLeaks(res.integrity, preserveMetadata);
    const outBytes =
      res.changed && res.bytes !== plain
        ? encryptPdfBytes(res.bytes, reEncryptOpts).bytes
        : savedBytes;
    return { bytes: outBytes, warnings: res.warnings };
  }
  const res = scrubAndVerifyPostRedaction(
    savedBytes,
    {
      scrubSideCopies: true,
      preserveMetadata,
      redactedTokens: [...redactedTokens],
      scrubAnnots,
      redactedFieldNames: [...redactedFieldNames],
      redactedAnnotNames: [...redactedAnnotNames],
      pruneUnreachableAnnots: pruneUnreachable,
      verifyIntegrity: encState === "unencrypted" && exclusive.length > 0,
      verifyTerms: exclusive,
    },
    core,
  );
  assertNoNonBodyReportLeaks(res.integrity, preserveMetadata);
  return { bytes: res.bytes, warnings: res.warnings };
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
  options?: ApplyRedactionsOptions,
): RedactionResult {
  const preserveMetadata = options?.preserveMetadata === true;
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
          {
            core: runtime.getCore() ?? undefined,
            password: runtime.getPassword(),
            preserveMetadata,
          },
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
      const saved = withoutPostSaveAnnotScrub(
        () => new Uint8Array(savePdfDocument(pdfium, docHandle)),
      );
      const post = runPostRedactSinglePass(
        runtime,
        saved,
        redactedFieldNames,
        redactedAnnotNames,
        removedAnnotCount > 0,
        redactedTokens,
        preserveMetadata,
      );
      const sideWarnings = filterSideWarnings(saved, post.warnings);
      if (sideWarnings.length > 0) {
        result.warnings = [...(result.warnings ?? []), ...sideWarnings];
      }
      if (post.bytes !== saved) runtime.reloadPdfBytesPreservingState(post.bytes);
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
