import { VellumError } from "../errors.js";
import * as histScrub from "./annotation-history-scrub.js";
import * as storeBridge from "./annotation-store-bridge.js";
import { isPreMutationEditError, withEditRollback } from "./edit-rollback.js";
import {
  changedAnnotations,
  executeWorkerSaveDocument,
  handleAnnotationWorkerRequest,
  markImportedAnnotPagesChanged,
} from "./pdf-worker-annot.js";
import { handleContentEditWorkerRequest } from "./pdf-worker-edit.js";
import { isWasmTrap, PdfWorkerGuard } from "./pdf-worker-guard.js";
import { handlePdfWorkerOffloadOp } from "./pdf-worker-ops.js";
import {
  executeWorkerDeletePage,
  executeWorkerMergeDocument,
  extractCurrentPages,
} from "./pdf-worker-page-ops.js";
import { WorkerProgressiveController } from "./pdf-worker-progressive.js";
import { extractPageFormFields, updatePageFormFieldWithRepair } from "./pdfium-forms.js";
import { extractPageLinks } from "./pdfium-links.js";
import { movePdfPage, rotatePdfPage } from "./pdfium-page-ops.js";
import { overlayAnnotations } from "./pdfium-render-overlay.js";
import { PdfiumRuntime } from "./pdfium-runtime.js";
import { renderPdfPageTile } from "./pdfium-tile.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";
import { acceptScriptPolicy } from "./script-approval.js";
import { executeWorkerRedactionsAtomic } from "./worker-redaction-exec.js";
import {
  clearRuntimeRemovedSecurity,
  handleRedactionSecurityRequest,
} from "./worker-redaction-security.js";

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const workerSelf = new PdfWorkerGuard((message, transfer) => scope.postMessage(message, transfer));
const runtime = new PdfiumRuntime(workerSelf);
const progressive = new WorkerProgressiveController();
const redactedFieldNames = new Set<string>();
const redactedAnnotNames = new Set<string>();
const sessionRedactedTokens = new Set<string>();
const clearRedactionSets = () => {
  redactedFieldNames.clear();
  redactedAnnotNames.clear();
  sessionRedactedTokens.clear();
  clearRuntimeRemovedSecurity(runtime);
};
// Store edits invalidate exports without marking the original PDF bytes as modified.
let annotationRevision = 0;

function runFormFieldOp(request: WorkerRequest): WorkerResponse | null {
  if (request.type === "getFormFields") {
    const { pdfium, docHandle, pages } = runtime.requireDoc();
    const page = pages[request.pageIndex];
    const formHandle = page ? runtime.getOrCreateFormHandle() : 0;
    const fields = page
      ? extractPageFormFields(
          pdfium,
          docHandle,
          request.pageIndex,
          page.width,
          page.height,
          runtime.readDocBytes(),
          formHandle || undefined,
        )
      : [];
    return { id: request.id, ok: true, type: "getFormFields", fields };
  }
  if (request.type === "setFormFieldValue") {
    const updated = withEditRollback(runtime, "update form field", () => {
      const { pdfium, docHandle } = runtime.requireDoc();
      const formHandle = runtime.getOrCreateFormHandle();
      const didUpdate = updatePageFormFieldWithRepair(
        pdfium,
        docHandle,
        request.pageIndex,
        request.annotIndex,
        request.value,
        runtime.readDocBytes(),
        formHandle || undefined,
        runtime.getPassword() === undefined,
        (bytes) => runtime.reloadPdfBytesPreservingState(bytes),
      );
      if (didUpdate) runtime.markDirty();
      return didUpdate;
    });
    return { id: request.id, ok: true, type: "setFormFieldValue", updated };
  }
  return null;
}

async function dispatchSubHandlers(request: WorkerRequest): Promise<WorkerResponse | null> {
  const annotation = handleAnnotationWorkerRequest(runtime, request);
  if (annotation) {
    if (changedAnnotations(request, annotation)) annotationRevision++;
    return annotation;
  }
  return (
    handleRedactionSecurityRequest(runtime, request) ??
    handleContentEditWorkerRequest(runtime, request) ??
    runFormFieldOp(request) ??
    (await progressive.handleRequest(runtime, request, clearRedactionSets))
  );
}

function guardRequest(request: WorkerRequest) {
  const current = progressive.guardRequest(request.type);
  if (request.type !== "saveDocument" && request.type !== "extractPages") return current;
  // Capture before the full download and image decoding. In-place edits often
  // keep the same PDFium handle and may start with the dirty bit already set.
  const content = runtime.getContentRevision();
  const marks = annotationRevision;
  return () => {
    current();
    if (content !== runtime.getContentRevision() || marks !== annotationRevision)
      throw new VellumError("PAGE_OPERATION_FAILED", "PDF changed while saving. Retry the save.");
  };
}

async function handleRequest(request: WorkerRequest): Promise<void> {
  if (!workerSelf.begin(request.id)) return;
  try {
    // Materialize progressive full bytes BEFORE running sub-handlers like forms/text/layers (#879).
    const current = guardRequest(request);
    await progressive.maybeMaterialize(runtime, request.type);
    if (request.type === "getFormFields")
      await progressive.ensurePageAvail(request.pageIndex, runtime);
    current();
    const subRes = await dispatchSubHandlers(request);
    current();
    if (subRes) {
      workerSelf.postMessage(subRes);
      return;
    }

    switch (request.type) {
      case "init": {
        const engineVersion = await runtime.init(
          request.wasmBaseUrl,
          request.assetIntegrity,
          request.customFontUrl,
          request.fontIntegrity,
          request.fontFetchTimeoutMs,
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "init", engineVersion });
        return;
      }
      case "open": {
        // Open new document BEFORE closing prior progressive session so failures preserve it (#876, #877).
        progressive.bumpOpenEpoch();
        const document = runtime.open(
          new Uint8Array(request.bytes),
          request.fileName,
          request.password,
        );
        progressive.close();
        clearRedactionSets();
        workerSelf.postMessage({ id: request.id, ok: true, type: "open", document });
        return;
      }
      case "render": {
        const { pageIndex, pixelWidth, pixelHeight, rotation } = request;
        await progressive.ensurePageAvail(pageIndex, runtime);
        current();
        const overlay = request.hideOverlayText
          ? overlayAnnotations(runtime.requireStore().storeHandle, pageIndex)
          : undefined;
        const pixels = runtime.renderPage(pageIndex, pixelWidth, pixelHeight, rotation, overlay);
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
        await progressive.ensurePageAvail(request.pageIndex, runtime);
        current();
        const { pdfium, docHandle } = runtime.requireDoc();
        const drawn = request.hideOverlayText
          ? overlayAnnotations(runtime.requireStore().storeHandle, request.pageIndex)
          : undefined;
        const tile = renderPdfPageTile(pdfium, docHandle, request, drawn);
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
        await progressive.ensurePageAvail(request.pageIndex, runtime);
        current();
        const content = runtime.getPageText(request.pageIndex);
        workerSelf.postMessage({ id: request.id, ok: true, type: "getPageText", content });
        return;
      }
      case "search": {
        const result = await runtime.search(request.query, request.options);
        workerSelf.postMessage({ id: request.id, ok: true, type: "search", result });
        return;
      }
      case "clearSearchIndex": {
        runtime.clearSearchIndex();
        workerSelf.postMessage({ id: request.id, ok: true, type: "clearSearchIndex" });
        return;
      }
      case "deletePage": {
        const document = withEditRollback(
          runtime,
          "delete page",
          () => executeWorkerDeletePage(runtime, request.pageIndex),
          { isPreMutation: (err) => isPreMutationEditError(err, "deletePage") },
        );
        const storeHandle = runtime.requireStore().storeHandle;
        histScrub.remapJournalForDeletePage(storeHandle, request.pageIndex);
        markImportedAnnotPagesChanged(storeHandle);
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "rotatePage": {
        const document = withEditRollback(
          runtime,
          "rotate page",
          () => {
            const { pdfium, docHandle, pageCount } = runtime.requireDoc();
            rotatePdfPage(pdfium, docHandle, request.pageIndex, request.deltaDegrees, pageCount);
            runtime.markDirty();
            const { core, storeHandle } = runtime.requireStore();
            storeBridge.remapStoreAnnotationsForRotatePage(
              core,
              storeHandle,
              request.pageIndex,
              request.deltaDegrees,
            );
            histScrub.remapJournalForRotatePage(
              storeHandle,
              request.pageIndex,
              request.deltaDegrees,
            );
            return runtime.refreshDocumentInfo();
          },
          { isPreMutation: (err) => isPreMutationEditError(err, "rotatePage") },
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "movePage": {
        const document = withEditRollback(
          runtime,
          "move page",
          () => {
            const { pdfium, docHandle, pageCount } = runtime.requireDoc();
            const { fromIndex, toIndex } = request;
            movePdfPage(pdfium, docHandle, fromIndex, toIndex, pageCount);
            if (fromIndex !== toIndex) {
              runtime.markDirty();
              const { core, storeHandle } = runtime.requireStore();
              storeBridge.remapStoreAnnotationsForMovePage(core, storeHandle, fromIndex, toIndex);
              histScrub.remapJournalForMovePage(storeHandle, fromIndex, toIndex);
              markImportedAnnotPagesChanged(storeHandle);
              runtime.invalidateSearchIndex();
            }
            return runtime.refreshDocumentInfo();
          },
          { isPreMutation: (err) => isPreMutationEditError(err, "movePage") },
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "mergeDocument": {
        const document = withEditRollback(
          runtime,
          "merge document",
          () => executeWorkerMergeDocument(runtime, request.bytes),
          { isPreMutation: (err) => isPreMutationEditError(err, "mergeDocument") },
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "saveDocument": {
        const pdfBytes = await executeWorkerSaveDocument(
          runtime,
          request.options,
          redactedFieldNames,
          current,
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "saveDocument", pdfBytes }, [
          pdfBytes,
        ]);
        return;
      }
      case "getFormFields":
      case "setFormFieldValue":
        return;
      case "getPageLinks": {
        await progressive.ensurePageAvail(request.pageIndex, runtime);
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const page = pages[request.pageIndex];
        const links = page
          ? extractPageLinks(pdfium, docHandle, request.pageIndex, page.width, page.height)
          : [];
        workerSelf.postMessage({ id: request.id, ok: true, type: "getPageLinks", links });
        return;
      }
      case "extractPages": {
        runtime.assertNotCorrupted("extract pages");
        const result = await extractCurrentPages(
          runtime,
          request.pageIndices,
          redactedFieldNames,
          current,
          request.options,
        );
        workerSelf.postMessage({ id: request.id, ok: true, type: "extractPages", ...result }, [
          result.pdfBytes,
        ]);
        return;
      }
      case "applyRedactions": {
        const result = executeWorkerRedactionsAtomic(
          {
            runtime,
            redactedFieldNames,
            redactedAnnotNames,
            sessionRedactedTokens,
            onAnnotationsChanged: () => {
              annotationRevision++;
            },
          },
          request.regions,
          request.options,
        );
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
      case "close":
        runtime.close();
        progressive.close();
        clearRedactionSets();
        workerSelf.postMessage({ id: request.id, ok: true, type: "close" });
        return;
    }
  } catch (err) {
    workerSelf.reportError(request.id, err);
  } finally {
    workerSelf.end(request.id);
  }
}

scope.onmessage = (event) => {
  if (acceptScriptPolicy(event)) return;
  void handleRequest(event.data);
};

// PDFium starts asynchronous instantiation without returning its promise to the loader.
self.addEventListener("unhandledrejection", (event) => {
  if (!isWasmTrap(event.reason)) return;
  event.preventDefault();
  workerSelf.onAbort();
});
