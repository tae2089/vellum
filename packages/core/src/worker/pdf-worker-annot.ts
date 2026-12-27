import { VellumError } from "../errors.js";
import { hasPdfByteToken } from "../pdf-object-parser.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { checkedSaveOptions } from "../save-options.js";
import type { SaveDocumentBufferResult } from "../types.js";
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
  syncLivePdfAnnotationsRemoved,
} from "./pdfium-annot-sync.js";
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
  const options = checkedSaveOptions(requestedOptions);
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  const passthrough = resolveSignedPdfSaveBytes(runtime.readDocBytes(), runtime.isDirty(), options);
  if (passthrough) {
    setLastSaveImageFallbackWarning(null);
    return { pdfBytes: passthrough, imageFallbackWarning: null, deduplicatedImageCount: 0 };
  }
  const { core, storeHandle } = runtime.requireStore();
  const annotations =
    options?.includeAnnotations === true ? listStoreAnnotations(core, storeHandle) : [];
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
        getImportedPdfAnnotations(storeHandle),
      );
      imageFallbackWarning = report.imageFallbackWarning;
      deduplicatedImageCount = Math.max(deduplicatedImageCount, report.deduplicatedImageCount);
      return report.pdfBytes;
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
  try {
    return runtime.requireDoc().pages;
  } catch {
    return [];
  }
}

function syncRemovedLiveAnnotations(
  runtime: PdfiumRuntime,
  storeHandle: number,
  ids: ReadonlySet<string> | "all",
): void {
  try {
    if (runtime.hasFullDocBytes() && hasPdfByteToken(runtime.readDocBytes(), "/ByteRange")) return;
    const { pdfium, docHandle, pages } = runtime.requireDoc();
    syncLivePdfAnnotationsRemoved(pdfium, docHandle, storeHandle, ids, pages);
  } catch {
    // Ignore when document handle is unavailable (e.g. unit test mocks).
  }
}

export function handleAnnotationWorkerRequest(
  runtime: PdfiumRuntime,
  request: WorkerRequest,
): WorkerResponse | null {
  if (!ANNOTATION_TYPES.has(request.type)) return null;
  const { core, storeHandle } = runtime.requireStore();
  switch (request.type) {
    case "addAnnotation":
      return {
        id: request.id,
        ok: true,
        type: "addAnnotation",
        annotationId: addStoreAnnotation(core, storeHandle, request.annotation),
      };
    case "removeAnnotation": {
      const changed = removeStoreAnnotation(core, storeHandle, request.annotationId);
      if (changed)
        syncRemovedLiveAnnotations(runtime, storeHandle, new Set([request.annotationId]));
      return {
        id: request.id,
        ok: true,
        type: "removeAnnotation",
        changed,
      };
    }
    case "updateAnnotation": {
      const changed = updateStoreAnnotation(core, storeHandle, request.annotation);
      if (changed)
        syncRemovedLiveAnnotations(runtime, storeHandle, new Set([request.annotation.id]));
      return {
        id: request.id,
        ok: true,
        type: "updateAnnotation",
        changed,
      };
    }
    case "clearAnnotations": {
      const changed = clearStoreAnnotations(core, storeHandle);
      if (changed) syncRemovedLiveAnnotations(runtime, storeHandle, "all");
      return {
        id: request.id,
        ok: true,
        type: "clearAnnotations",
        changed,
      };
    }
    case "listAnnotations":
      return {
        id: request.id,
        ok: true,
        type: "listAnnotations",
        annotations: listStoreAnnotations(core, storeHandle),
      };
    case "undo":
      return { id: request.id, ok: true, type: "undo", changed: undoStore(core, storeHandle) };
    case "redo":
      return { id: request.id, ok: true, type: "redo", changed: redoStore(core, storeHandle) };
    case "getHistoryState":
      return {
        id: request.id,
        ok: true,
        type: "getHistoryState",
        history: getStoreHistoryState(core, storeHandle),
      };
    case "exportXfdf":
      return {
        id: request.id,
        ok: true,
        type: "exportXfdf",
        xfdf: exportStoreXfdf(core, storeHandle, safeDocPages(runtime)),
      };
    case "importXfdf":
      return {
        id: request.id,
        ok: true,
        type: "importXfdf",
        count: importStoreXfdf(
          core,
          storeHandle,
          request.xfdf,
          safeDocPages(runtime),
          request.mode ? { mode: request.mode } : undefined,
        ),
      };
    case "exportAnnotationsJson":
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
