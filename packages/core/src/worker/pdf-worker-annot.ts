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
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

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
    case "removeAnnotation":
      return {
        id: request.id,
        ok: true,
        type: "removeAnnotation",
        changed: removeStoreAnnotation(core, storeHandle, request.annotationId),
      };
    case "updateAnnotation":
      return {
        id: request.id,
        ok: true,
        type: "updateAnnotation",
        changed: updateStoreAnnotation(core, storeHandle, request.annotation),
      };
    case "clearAnnotations":
      return {
        id: request.id,
        ok: true,
        type: "clearAnnotations",
        changed: clearStoreAnnotations(core, storeHandle),
      };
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
