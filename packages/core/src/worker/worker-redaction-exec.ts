import type {
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionRemainingLocation,
  RedactionResult,
} from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import {
  clearStoreHistoryJournal,
  cloneStoreHistorySnapshot,
  restoreStoreHistorySnapshot,
  scrubStoreAnnotationsForRedactions,
} from "./annotation-history-scrub.js";
import { listStoreAnnotations } from "./annotation-store-bridge.js";
import { captureLiveDocSnapshot, restoreLiveDocSnapshot } from "./edit-rollback.js";
import { scrubAndVerifyPostRedaction } from "./pdf-redact-post-wasm-bridge.js";
import {
  formatRemainingLocationWarnings,
  scanRemainingStoreAnnotations,
  sortAndDedupeRemainingLocations,
} from "./pdf-redact-remaining-scan.js";
import { withoutPostSaveAnnotScrub } from "./pdf-redact-save-hook.js";
import { decryptToPlainBytes } from "./pdf-worker-save.js";
import {
  cloneImportedPdfAnnotations,
  migrateImportedPdfAnnotations,
  restoreImportedPdfAnnotations,
} from "./pdfium-annot-sync.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import { applyPdfRedactions } from "./pdfium-redaction.js";
import { withRedactedAnnotNameCollector } from "./pdfium-redaction-annot.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import {
  applyPostRedactSecurityReload,
  capturePreRedactSecurityContext,
  type PreRedactSecurityContext,
  restoreAfterFailedRedaction,
} from "./worker-redaction-security.js";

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
  excludeRemainingTerms: readonly string[],
): { bytes: Uint8Array; warnings: string[]; remainingLocations: RedactionRemainingLocation[] } {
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
  const baseReq = {
    scrubSideCopies: true,
    preserveMetadata,
    redactedTokens: [...redactedTokens],
    scrubAnnots,
    redactedFieldNames: [...redactedFieldNames],
    redactedAnnotNames: [...redactedAnnotNames],
    pruneUnreachableAnnots: pruneUnreachable,
    scanRemainingLocations: redactedTokens.size > 0,
    excludeRemainingTerms,
  };
  const res = scrubAndVerifyPostRedaction(
    savedBytes,
    {
      ...baseReq,
      verifyIntegrity: encState === "unencrypted" && exclusive.length > 0,
      verifyTerms: exclusive,
    },
    core,
  );
  return {
    bytes: res.bytes,
    warnings: res.warnings,
    remainingLocations: res.remainingLocations,
  };
}

export interface WorkerRedactionContext {
  runtime: PdfiumRuntime;
  redactedFieldNames: Set<string>;
  redactedAnnotNames: Set<string>;
  sessionRedactedTokens?: Set<string>;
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
  const isEnc = detectPdfEncryptionState(savedBytes) === "encrypted";
  return warnings.filter(
    (w) =>
      w !== "Cleared PDF document /Info metadata during redaction." &&
      w !== "Cleared PDF XMP /Metadata streams during redaction." &&
      (!isEnc || w !== "Encrypted or unparseable PDF detected; side-copy scrub skipped."),
  );
}

/**
 * Executes PDF redaction atomically across PDF content objects, annotation/form-field
 * display data (`/AP`, `/MK`, `/RC`, `/Popup`, `/IRT`, orphan streams), AND viewer-added/
 * imported annotations + undo/redo edit history, rolling back to the exact live pre-redaction
 * state on any failure and blocking saves if rollback itself fails (#1335, #1558, #1589).
 */
function collectStoreRemaining(
  runtime: PdfiumRuntime,
  tokens: readonly string[],
  excludeTerms: readonly string[],
): RedactionRemainingLocation[] {
  try {
    const { core, storeHandle } = runtime.requireStore();
    return scanRemainingStoreAnnotations(
      listStoreAnnotations(core, storeHandle),
      tokens,
      excludeTerms,
    );
  } catch {
    return [];
  }
}

function commitWorkerPostRedaction(args: {
  ctx: WorkerRedactionContext;
  result: RedactionResult;
  regions: readonly RedactionRegion[];
  removedAnnotCount: number;
  redactedTokens: ReadonlySet<string>;
  beforeSessionTokens: ReadonlySet<string>;
  preserveMetadata: boolean;
  excludeRemainingTerms: readonly string[];
  blockOnRemainingLocations: boolean;
  secCtx: PreRedactSecurityContext;
}): void {
  const { ctx, result, regions, removedAnnotCount, redactedTokens, beforeSessionTokens, secCtx } =
    args;
  const { runtime, redactedFieldNames, redactedAnnotNames } = ctx;
  const { pdfium, docHandle } = runtime.requireDoc();
  const scanTokens = new Set([...beforeSessionTokens, ...redactedTokens]);
  const saved = withoutPostSaveAnnotScrub(() => new Uint8Array(savePdfDocument(pdfium, docHandle)));
  const post = runPostRedactSinglePass(
    runtime,
    saved,
    redactedFieldNames,
    redactedAnnotNames,
    removedAnnotCount > 0,
    scanTokens,
    args.preserveMetadata,
    args.excludeRemainingTerms,
  );
  const storeRemaining = collectStoreRemaining(
    runtime,
    [...scanTokens],
    args.excludeRemainingTerms,
  );
  const remainingLocations = sortAndDedupeRemainingLocations([
    ...post.remainingLocations,
    ...storeRemaining,
  ]);
  if (args.blockOnRemainingLocations && remainingLocations.length > 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Redacted information may still exist in unredacted document elements.",
    );
  }
  if (remainingLocations.length > 0) result.remainingLocations = remainingLocations;
  const hasBookmarkLoc = remainingLocations.some((l) => l.kind === "bookmark");
  const baseSideWarnings = filterSideWarnings(saved, post.warnings).filter(
    (w) =>
      !(hasBookmarkLoc && w === "Redacted information may remain in PDF bookmarks (/Outlines)."),
  );
  const mergedWarnings = [
    ...new Set([
      ...(result.warnings ?? []),
      ...baseSideWarnings,
      ...formatRemainingLocationWarnings(remainingLocations),
    ]),
  ];
  if (mergedWarnings.length > 0) result.warnings = mergedWarnings;
  applyPostRedactSecurityReload(runtime, secCtx, post.bytes, saved, result);
  for (const tok of redactedTokens) ctx.sessionRedactedTokens?.add(tok);
  runtime.markDirty();
  runtime.invalidateSearchIndex(regions.map((region) => region.pageIndex));
}

function restoreRedactionSets(
  ctx: WorkerRedactionContext,
  beforeFields: ReadonlySet<string>,
  beforeAnnotNames: ReadonlySet<string>,
  beforeSessionTokens: ReadonlySet<string>,
): void {
  ctx.redactedFieldNames.clear();
  for (const f of beforeFields) ctx.redactedFieldNames.add(f);
  ctx.redactedAnnotNames.clear();
  for (const nm of beforeAnnotNames) ctx.redactedAnnotNames.add(nm);
  if (ctx.sessionRedactedTokens) {
    ctx.sessionRedactedTokens.clear();
    for (const t of beforeSessionTokens) ctx.sessionRedactedTokens.add(t);
  }
}

export function executeWorkerRedactionsAtomic(
  ctx: WorkerRedactionContext,
  regions: RedactionRegion[],
  options?: ApplyRedactionsOptions,
): RedactionResult {
  const preserveMetadata = options?.preserveMetadata === true;
  const { runtime, redactedFieldNames, redactedAnnotNames, onAnnotationsChanged } = ctx;
  runtime.assertNotCorrupted("apply redactions");
  const initialDoc = runtime.requireDoc();
  const beforeBytes = captureLiveDocSnapshot(runtime);
  const secCtx = capturePreRedactSecurityContext(runtime, beforeBytes);
  const beforeFields = new Set(redactedFieldNames);
  const beforeAnnotNames = new Set(redactedAnnotNames);
  const beforeSessionTokens = new Set(ctx.sessionRedactedTokens);
  const storeState = captureStoreRollbackState(runtime);

  let swappedStoreHandle = 0;
  try {
    let workingBytes = beforeBytes;
    if (secCtx.wasEncrypted) {
      workingBytes = decryptToPlainBytes(
        initialDoc.pdfium,
        initialDoc.docHandle,
        beforeBytes,
        secCtx.beforePassword,
      );
      runtime.reloadPdfBytesPreservingState(workingBytes, null);
    }
    const { pdfium, docHandle, pages } = runtime.requireDoc();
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
          workingBytes,
          redactedTokens,
          {
            core: runtime.getCore() ?? undefined,
            password: runtime.getPassword(),
            preserveMetadata,
            reloadDocBytes: (next) => {
              runtime.reloadPdfBytesPreservingState(next);
              return runtime.requireDoc().docHandle;
            },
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
        result.appliedRegions >= regions.length,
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
      commitWorkerPostRedaction({
        ctx,
        result,
        regions,
        removedAnnotCount,
        redactedTokens,
        beforeSessionTokens,
        preserveMetadata,
        excludeRemainingTerms: options?.excludeRemainingTerms ?? [],
        blockOnRemainingLocations: options?.blockOnRemainingLocations === true,
        secCtx,
      });
    } else if (secCtx.wasEncrypted) {
      runtime.reloadPdfBytesPreservingState(beforeBytes, secCtx.beforePassword ?? null);
    }

    if (swappedStoreHandle && storeState.coreRef && storeState.oldStoreHandle) {
      clearStoreHistoryJournal(storeState.oldStoreHandle);
      storeState.coreRef._vellum_rs_store_destroy(storeState.oldStoreHandle);
    }
    return result;
  } catch (err) {
    restoreRedactionSets(ctx, beforeFields, beforeAnnotNames, beforeSessionTokens);
    rollbackStoreState(runtime, storeState, swappedStoreHandle);
    if (!restoreAfterFailedRedaction(runtime, beforeBytes, secCtx)) {
      restoreLiveDocSnapshot(runtime, beforeBytes, "Redaction", err);
    }
    throw err;
  }
}
