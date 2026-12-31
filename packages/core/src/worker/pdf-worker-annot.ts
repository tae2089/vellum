import { VellumError } from "../errors.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { pdfHasSignatureByteRange } from "../pdf-trailer-resolve.js";
import { checkedSaveOptions } from "../save-options.js";
import type { SaveDocumentBufferResult } from "../types.js";
import { JOURNALS, workspaceReplayOrder } from "./annotation-history-journal.js";
import {
  recordJournalAdd,
  recordJournalRedo,
  recordJournalRemove,
  recordJournalReplaceAll,
  recordJournalUndo,
  recordJournalUpdate,
  restoreMovedMark,
} from "./annotation-history-scrub.js";
import {
  addStoreAnnotation,
  clearStoreAnnotations,
  exportStoreJson,
  exportStoreXfdf,
  getStoreHistoryState,
  importStoreXfdf,
  listStoreAnnotations,
  redoStore,
  removeStoreAnnotation,
  undoStore,
  updateStoreAnnotation,
} from "./annotation-store-bridge.js";
import { resolveSignedPdfSaveBytes, runWorkerSaveDocument } from "./pdf-worker-save.js";
import { prepareAnnotationImages } from "./pdfium-annot-appearance.js";
import { bakeAnnotationsAndSaveWithReport } from "./pdfium-annot-export.js";
import {
  getImportedPdfAnnotations,
  markImportedAnnotPagesChanged,
  renderedSignatureIds,
  syncLivePdfAnnotationsRemoved,
} from "./pdfium-annot-sync.js";
import { withFreeTextAppearances } from "./pdfium-freetext-appearance.js";
import { scrubRedactedFieldValues } from "./pdfium-redaction-scrub.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";
import {
  assertNoAbortedSignatureFallbacks,
  buildImageFallbackWarning,
  getPreparedAnnotationImagesMeta,
  notifyImageFallbackWarning,
  setLastSaveImageFallbackWarning,
} from "./stamp-image-budget.js";

export { getImportedPdfAnnotations, markImportedAnnotPagesChanged };

export async function executeWorkerSaveDocumentWithReport(
  runtime: PdfiumRuntime,
  requestedOptions: Extract<WorkerRequest, { type: "saveDocument" }>["options"],
  redactedFieldNames: Set<string>,
  assertCurrent: () => void,
): Promise<SaveDocumentBufferResult> {
  runtime.assertNotCorrupted?.("save document");
  const { core, storeHandle } = runtime.requireStore();
  // Updating an imported mark removes its live PDFium appearance. A dirty form
  // snapshot must still open with the original thread as its Undo floor.
  const baseline = requestedOptions?.workspaceBaseline
    ? JOURNALS.get(storeHandle)?.base
    : undefined;
  const tracker = getImportedPdfAnnotations(storeHandle);
  // Never reintroduce removed annotations or rewrite an untouched PDF layer.
  let base: typeof baseline;
  if (baseline?.length && baseline.some((a) => !tracker?.entries.has(a.id))) {
    const live = new Set(listStoreAnnotations(core, storeHandle).map((a) => a.id));
    const retained = baseline.filter((a) => live.has(a.id));
    if (retained.some((a) => !tracker?.entries.has(a.id))) base = retained;
  }
  const options = checkedSaveOptions(
    base?.length ? { ...requestedOptions, includeAnnotations: true } : requestedOptions,
  );
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  const passthrough = resolveSignedPdfSaveBytes(runtime.readDocBytes(), runtime.isDirty(), options);
  if (passthrough) {
    setLastSaveImageFallbackWarning(null);
    return { pdfBytes: passthrough, imageFallbackWarning: null, deduplicatedImageCount: 0 };
  }
  const annotations = options?.includeAnnotations
    ? (base ?? listStoreAnnotations(core, storeHandle))
    : [];
  const hasBudgetOptions =
    options?.maxImagePixels !== undefined ||
    options?.maxTotalImagePixels !== undefined ||
    options?.abortOnSignatureImageFailure !== undefined;
  const imgs = hasBudgetOptions
    ? await prepareAnnotationImages(annotations, {
        maxImagePixels: options?.maxImagePixels,
        maxTotalImagePixels: options?.maxTotalImagePixels,
        abortOnSignatureImageFailure: options?.abortOnSignatureImageFailure,
      })
    : await prepareAnnotationImages(annotations);
  assertCurrent();
  if (runtime.requireDoc().docHandle !== docHandle) {
    throw new VellumError("DOCUMENT_NOT_LOADED", "PDF was reloaded while preparing images.");
  }
  const preMeta = getPreparedAnnotationImagesMeta(imgs);
  if (preMeta && preMeta.fallbackEntries.length > 0) {
    const preWarning = buildImageFallbackWarning(preMeta.fallbackEntries);
    assertNoAbortedSignatureFallbacks(preWarning, options);
  }
  let imageFallbackWarning: SaveDocumentBufferResult["imageFallbackWarning"] = null;
  let deduplicatedImageCount = preMeta?.deduplicatedCount ?? 0;
  const pdfBytes = runWorkerSaveDocument(
    runtime,
    options,
    () => {
      const report = bakeAnnotationsAndSaveWithReport(
        pdfium,
        docHandle,
        pages,
        annotations,
        options,
        runtime.getPassword(),
        imgs,
        tracker,
      );
      imageFallbackWarning = report.imageFallbackWarning;
      deduplicatedImageCount = Math.max(deduplicatedImageCount, report.deduplicatedImageCount);
      return withFreeTextAppearances(pdfium, docHandle, pages, annotations, report.pdfBytes);
    },
    (b) => (redactedFieldNames.size > 0 ? scrubRedactedFieldValues(b, redactedFieldNames) : b),
    (b, opt) => optimizePdfBytes(b, opt).bytes,
  );
  setLastSaveImageFallbackWarning(imageFallbackWarning);
  if (imageFallbackWarning) notifyImageFallbackWarning(imageFallbackWarning);
  return { pdfBytes, imageFallbackWarning, deduplicatedImageCount };
}

export async function executeWorkerSaveDocument(
  runtime: PdfiumRuntime,
  requestedOptions: Extract<WorkerRequest, { type: "saveDocument" }>["options"],
  redactedFieldNames: Set<string>,
  assertCurrent: () => void,
): Promise<ArrayBuffer> {
  const report = await executeWorkerSaveDocumentWithReport(
    runtime,
    requestedOptions,
    redactedFieldNames,
    assertCurrent,
  );
  return report.pdfBytes;
}

const ANNOTATION_TYPES = new Set<WorkerRequest["type"]>([
  "addAnnotation",
  "removeAnnotation",
  "updateAnnotation",
  "clearAnnotations",
  "listAnnotations",
  "undo",
  "redo",
  "getHistoryState",
  "exportXfdf",
  "importXfdf",
  "exportAnnotationsJson",
]);

/** Replacing the store can remove all previous marks even if the import count is zero. */
export function changedAnnotations(request: WorkerRequest, response: WorkerResponse): boolean {
  if (!response.ok) return false;
  if (response.type === "addAnnotation") return true;
  if (response.type === "importXfdf") {
    return response.count > 0 || (request.type === "importXfdf" && request.mode === "replace");
  }
  return "changed" in response && response.changed;
}

function safeDocPages(runtime: PdfiumRuntime) {
  return runtime.hasDoc() ? runtime.requireDoc().pages : [];
}

function syncRemovedLiveAnnotations(
  runtime: PdfiumRuntime,
  storeHandle: number,
  ids: ReadonlySet<string> | "all",
): void {
  if (!runtime.hasDoc()) return;
  if (runtime.hasFullDocBytes() && pdfHasSignatureByteRange(runtime.readDocBytes())) return;
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  syncLivePdfAnnotationsRemoved(pdfium, docHandle, storeHandle, ids, pages);
}

function runStoreMutation(
  runtime: PdfiumRuntime,
  core: ReturnType<PdfiumRuntime["requireStore"]>["core"],
  storeHandle: number,
  request: WorkerRequest,
): WorkerResponse | null {
  switch (request.type) {
    case "addAnnotation": {
      const before = listStoreAnnotations(core, storeHandle);
      const annotationId = addStoreAnnotation(core, storeHandle, request.annotation);
      recordJournalAdd(core, storeHandle, before, { ...request.annotation, id: annotationId });
      return { id: request.id, ok: true, type: "addAnnotation", annotationId };
    }
    case "removeAnnotation": {
      const before = listStoreAnnotations(core, storeHandle);
      const changed = removeStoreAnnotation(core, storeHandle, request.annotationId);
      if (changed) {
        // The store cascades deletion through replies. Mirror the complete delta in PDFium.
        const after = listStoreAnnotations(core, storeHandle);
        recordJournalRemove(core, storeHandle, before, after);
        const removed = new Set(before.map((a) => a.id));
        for (const a of after) removed.delete(a.id);
        syncRemovedLiveAnnotations(runtime, storeHandle, removed);
      }
      return { id: request.id, ok: true, type: "removeAnnotation", changed };
    }
    case "updateAnnotation": {
      const before = listStoreAnnotations(core, storeHandle);
      const previous = before.find((a) => a.id === request.annotation.id);
      const changed = updateStoreAnnotation(core, storeHandle, request.annotation);
      if (changed) {
        if (previous) recordJournalUpdate(core, storeHandle, before, previous, request.annotation);
        syncRemovedLiveAnnotations(runtime, storeHandle, new Set([request.annotation.id]));
      }
      const restored = !previous && restoreMovedMark(core, storeHandle, request.annotation);
      return { id: request.id, ok: true, type: "updateAnnotation", changed: changed || restored };
    }
    case "clearAnnotations": {
      const before = listStoreAnnotations(core, storeHandle);
      const changed = clearStoreAnnotations(core, storeHandle);
      if (changed) {
        recordJournalReplaceAll(core, storeHandle, before, []);
        syncRemovedLiveAnnotations(runtime, storeHandle, "all");
      }
      return { id: request.id, ok: true, type: "clearAnnotations", changed };
    }
    default:
      return null;
  }
}

export function handleAnnotationWorkerRequest(
  runtime: PdfiumRuntime,
  request: WorkerRequest,
): WorkerResponse | null {
  if (!ANNOTATION_TYPES.has(request.type)) return null;
  const { core, storeHandle } = runtime.requireStore();
  // Rust also records adds used to seed an imported document. Only commands
  // above the journal baseline belong to this editing session.
  const atBaseline = JOURNALS.get(storeHandle)?.undo.length === 0;
  const mutated = runStoreMutation(runtime, core, storeHandle, request);
  if (mutated) return mutated;
  switch (request.type) {
    case "listAnnotations":
      return {
        ...renderedSignatureIds(storeHandle),
        id: request.id,
        ok: true,
        type: "listAnnotations",
        annotations:
          request.order === "workspace"
            ? workspaceReplayOrder(
                listStoreAnnotations(core, storeHandle),
                JOURNALS.get(storeHandle),
              )
            : listStoreAnnotations(core, storeHandle),
      };
    case "undo": {
      const changed = !atBaseline && undoStore(core, storeHandle);
      if (changed) recordJournalUndo(storeHandle);
      return { id: request.id, ok: true, type: "undo", changed };
    }
    case "redo": {
      const changed = redoStore(core, storeHandle);
      if (changed) recordJournalRedo(storeHandle);
      return { id: request.id, ok: true, type: "redo", changed };
    }
    case "getHistoryState":
      return {
        id: request.id,
        ok: true,
        type: "getHistoryState",
        history: {
          ...getStoreHistoryState(core, storeHandle),
          ...(atBaseline ? { canUndo: false } : {}),
        },
      };
    case "exportXfdf":
      runtime.assertNotCorrupted?.("export XFDF");
      return {
        id: request.id,
        ok: true,
        type: "exportXfdf",
        xfdf: exportStoreXfdf(core, storeHandle, safeDocPages(runtime)),
      };
    case "importXfdf": {
      const before = listStoreAnnotations(core, storeHandle);
      const count = importStoreXfdf(
        core,
        storeHandle,
        request.xfdf,
        safeDocPages(runtime),
        request.mode ? { mode: request.mode } : undefined,
      );
      if (count > 0 || request.mode === "replace") {
        recordJournalReplaceAll(core, storeHandle, before, listStoreAnnotations(core, storeHandle));
      }
      return { id: request.id, ok: true, type: "importXfdf", count };
    }
    case "exportAnnotationsJson":
      runtime.assertNotCorrupted?.("export annotations JSON");
      return {
        id: request.id,
        ok: true,
        type: "exportAnnotationsJson",
        json: exportStoreJson(core, storeHandle),
      };
    default:
      return null;
  }
}
