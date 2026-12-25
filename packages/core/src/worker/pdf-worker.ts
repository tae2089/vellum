import { toVellumError } from "../errors.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import {
  addStoreAnnotation,
  clearStoreAnnotations,
  exportStoreJson,
  exportStoreXfdf,
  getStoreHistoryState,
  importStoreXfdf,
  listStoreAnnotations,
  redoStore,
  remapStoreAnnotationsForDeletePage,
  remapStoreAnnotationsForMovePage,
  removeStoreAnnotation,
  undoStore,
  updateStoreAnnotation,
} from "./annotation-store-bridge.js";
import { handleContentEditWorkerRequest } from "./pdf-worker-edit.js";
import { handlePdfWorkerOffloadOp } from "./pdf-worker-ops.js";
import { resolveSignedPdfSaveBytes, runWorkerSaveDocument } from "./pdf-worker-save.js";
import { prepareAnnotationImages } from "./pdfium-annot-appearance.js";
import { bakeAnnotationsAndSave } from "./pdfium-annot-export.js";
import { extractPageFormFields, updatePageFormFieldValue } from "./pdfium-forms.js";
import { extractPageLinks } from "./pdfium-links.js";
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfDocument,
  movePdfPage,
  rotatePdfPage,
} from "./pdfium-page-ops.js";
import { applyPdfRedactions } from "./pdfium-redaction.js";
import { scrubRedactedFieldValues } from "./pdfium-redaction-scrub.js";
import { PdfiumRuntime } from "./pdfium-runtime.js";
import { renderPdfPageTile } from "./pdfium-tile.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = self as unknown as WorkerScope;

const runtime = new PdfiumRuntime();
const redactedFieldNames = new Set<string>();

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

function handleAnnotationRequest(request: WorkerRequest): WorkerResponse | null {
  if (!ANNOTATION_TYPES.has(request.type)) {
    return null;
  }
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
        xfdf: exportStoreXfdf(core, storeHandle),
      };
    case "importXfdf":
      return {
        id: request.id,
        ok: true,
        type: "importXfdf",
        count: importStoreXfdf(core, storeHandle, request.xfdf),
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

async function handleRequest(request: WorkerRequest): Promise<void> {
  try {
    const annotRes = handleAnnotationRequest(request);
    if (annotRes) {
      workerSelf.postMessage(annotRes);
      return;
    }
    const editRes = handleContentEditWorkerRequest(runtime, request);
    if (editRes) {
      workerSelf.postMessage(editRes);
      return;
    }

    switch (request.type) {
      case "init": {
        const engineVersion = await runtime.init(request.wasmBaseUrl);
        workerSelf.postMessage({ id: request.id, ok: true, type: "init", engineVersion });
        return;
      }
      case "open": {
        redactedFieldNames.clear();
        const document = runtime.open(
          new Uint8Array(request.bytes),
          request.fileName,
          request.password,
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "open", document });
        return;
      }
      case "render": {
        const pixels = runtime.renderPage(
          request.pageIndex,
          request.pixelWidth,
          request.pixelHeight,
          request.rotation,
        );
        workerSelf.postMessage(
          {
            id: request.id,
            ok: true,
            type: "render",
            width: request.pixelWidth,
            height: request.pixelHeight,
            pixels,
          },
          [pixels],
        );
        return;
      }
      case "renderTile": {
        const { pdfium, docHandle } = runtime.requireDoc();
        const tile = renderPdfPageTile(pdfium, docHandle, request);
        workerSelf.postMessage(
          {
            id: request.id,
            ok: true,
            type: "renderTile",
            width: tile.width,
            height: tile.height,
            pixels: tile.pixels,
          },
          [tile.pixels],
        );
        return;
      }
      case "getPageText": {
        const content = runtime.getPageText(request.pageIndex);
        workerSelf.postMessage({ id: request.id, ok: true, type: "getPageText", content });
        return;
      }
      case "search": {
        const result = runtime.search(request.query, request.options);
        workerSelf.postMessage({ id: request.id, ok: true, type: "search", result });
        return;
      }
      case "deletePage": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        deletePdfPage(pdfium, docHandle, request.pageIndex, pageCount);
        runtime.markDirty();
        const { core, storeHandle } = runtime.requireStore();
        remapStoreAnnotationsForDeletePage(core, storeHandle, request.pageIndex);
        runtime.invalidateSearchIndex();
        const document = runtime.refreshDocumentInfo();
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "rotatePage": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        rotatePdfPage(pdfium, docHandle, request.pageIndex, request.deltaDegrees, pageCount);
        runtime.markDirty();
        const document = runtime.refreshDocumentInfo();
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "movePage": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        movePdfPage(pdfium, docHandle, request.fromIndex, request.toIndex, pageCount);
        runtime.markDirty();
        const { core, storeHandle } = runtime.requireStore();
        remapStoreAnnotationsForMovePage(core, storeHandle, request.fromIndex, request.toIndex);
        runtime.invalidateSearchIndex();
        const document = runtime.refreshDocumentInfo();
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "mergeDocument": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        mergePdfDocument(pdfium, docHandle, new Uint8Array(request.bytes), pageCount);
        runtime.markDirty();
        runtime.invalidateSearchIndex();
        const document = runtime.refreshDocumentInfo();
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "saveDocument": {
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const passthrough = resolveSignedPdfSaveBytes(
          runtime.readDocBytes(),
          runtime.isDirty(),
          request.options,
        );
        if (passthrough) {
          workerSelf.postMessage(
            { id: request.id, ok: true, type: "saveDocument", pdfBytes: passthrough },
            [passthrough],
          );
          return;
        }
        const annotations =
          request.options?.includeAnnotations === true
            ? listStoreAnnotations(runtime.requireStore().core, runtime.requireStore().storeHandle)
            : [];
        const imgs = await prepareAnnotationImages(annotations);
        const pdfBytes = runWorkerSaveDocument(
          runtime,
          request.options,
          () =>
            bakeAnnotationsAndSave(
              pdfium,
              docHandle,
              pages,
              annotations,
              request.options,
              runtime.getPassword(),
              imgs,
            ),
          (b) =>
            redactedFieldNames.size > 0 ? scrubRedactedFieldValues(b, redactedFieldNames) : b,
          (b, opt) => optimizePdfBytes(b, opt).bytes,
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "saveDocument", pdfBytes }, [
          pdfBytes,
        ]);
        return;
      }
      case "getFormFields": {
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const page = pages[request.pageIndex];
        const fields = page
          ? extractPageFormFields(
              pdfium,
              docHandle,
              request.pageIndex,
              page.width,
              page.height,
              runtime.readDocBytes(),
            )
          : [];
        workerSelf.postMessage({ id: request.id, ok: true, type: "getFormFields", fields });
        return;
      }
      case "setFormFieldValue": {
        const { pdfium, docHandle } = runtime.requireDoc();
        const updated = updatePageFormFieldValue(
          pdfium,
          docHandle,
          request.pageIndex,
          request.annotIndex,
          request.value,
          runtime.readDocBytes(),
        );
        if (updated) runtime.markDirty();
        workerSelf.postMessage({ id: request.id, ok: true, type: "setFormFieldValue", updated });
        return;
      }
      case "getPageLinks": {
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const page = pages[request.pageIndex];
        const links = page
          ? extractPageLinks(pdfium, docHandle, request.pageIndex, page.width, page.height)
          : [];
        workerSelf.postMessage({ id: request.id, ok: true, type: "getPageLinks", links });
        return;
      }
      case "extractPages": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        const pdfBytes = extractPdfPages(pdfium, docHandle, request.pageIndices, pageCount);
        workerSelf.postMessage({ id: request.id, ok: true, type: "extractPages", pdfBytes }, [
          pdfBytes,
        ]);
        return;
      }
      case "applyRedactions": {
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const result = applyPdfRedactions(
          pdfium,
          docHandle,
          pages,
          request.regions,
          redactedFieldNames,
        );
        if (result.pagesModified > 0) {
          runtime.markDirty();
          runtime.invalidateSearchIndex(request.regions.map((region) => region.pageIndex));
        }
        workerSelf.postMessage({ id: request.id, ok: true, type: "applyRedactions", result });
        return;
      }
      case "verifySignatures": {
        const report = runtime.verifySignatures(request.options);
        workerSelf.postMessage({ id: request.id, ok: true, type: "verifySignatures", report });
        return;
      }
      case "getTextObjects":
      case "replaceTextObject":
      case "setLayerVisibility":
        return;
      case "validateCompliance":
      case "optimizeDocument":
      case "convertToPdfA2b": {
        handlePdfWorkerOffloadOp(
          runtime,
          request,
          (m, t) => workerSelf.postMessage(m, t),
          redactedFieldNames,
        );
        return;
      }
      case "close": {
        redactedFieldNames.clear();
        runtime.close();
        workerSelf.postMessage({ id: request.id, ok: true, type: "close" });
        return;
      }
    }
  } catch (err) {
    const vellumErr = toVellumError(err);
    workerSelf.postMessage({
      id: request.id,
      ok: false,
      code: vellumErr.code,
      message: vellumErr.message,
    });
  }
}

workerSelf.onmessage = (event) => {
  void handleRequest(event.data);
};
