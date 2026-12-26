import { VellumError } from "../errors.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { checkedSaveOptions } from "../save-options.js";
import {
  listStoreAnnotations,
  remapStoreAnnotationsForMovePage,
  remapStoreAnnotationsForRotatePage,
} from "./annotation-store-bridge.js";
import { changedAnnotations, handleAnnotationWorkerRequest } from "./pdf-worker-annot.js";
import { handleContentEditWorkerRequest } from "./pdf-worker-edit.js";
import { isWasmTrap, PdfWorkerGuard } from "./pdf-worker-guard.js";
import { handlePdfWorkerOffloadOp } from "./pdf-worker-ops.js";
import { executeWorkerDeletePage, executeWorkerMergeDocument } from "./pdf-worker-page-ops.js";
import { WorkerProgressiveController } from "./pdf-worker-progressive.js";
import { resolveSignedPdfSaveBytes, runWorkerSaveDocument } from "./pdf-worker-save.js";
import { prepareAnnotationImages } from "./pdfium-annot-appearance.js";
import { bakeAnnotationsAndSave } from "./pdfium-annot-export.js";
import { extractPageFormFields, updatePageFormFieldValue } from "./pdfium-forms.js";
import { extractPageLinks } from "./pdfium-links.js";
import { extractPdfPages, movePdfPage, rotatePdfPage, savePdfDocument } from "./pdfium-page-ops.js";
import { applyPdfRedactions } from "./pdfium-redaction.js";
import { scrubRedactedSideCopies } from "./pdfium-redaction-metadata.js";
import { scrubRedactedFieldValues } from "./pdfium-redaction-scrub.js";
import { PdfiumRuntime } from "./pdfium-runtime.js";
import { renderPdfPageTile } from "./pdfium-tile.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";
import { acceptScriptPolicy } from "./script-approval.js";

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const workerSelf = new PdfWorkerGuard((message, transfer) => scope.postMessage(message, transfer));
const runtime = new PdfiumRuntime(workerSelf);
const progressive = new WorkerProgressiveController();
const redactedFieldNames = new Set<string>();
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
    const { pdfium, docHandle } = runtime.requireDoc();
    const formHandle = runtime.getOrCreateFormHandle();
    const updated = updatePageFormFieldValue(
      pdfium,
      docHandle,
      request.pageIndex,
      request.annotIndex,
      request.value,
      runtime.readDocBytes(),
      formHandle || undefined,
    );
    if (updated) runtime.markDirty();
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
    handleContentEditWorkerRequest(runtime, request) ??
    runFormFieldOp(request) ??
    (await progressive.handleRequest(runtime, request, () => redactedFieldNames.clear()))
  );
}

function executeWorkerRedactions(
  regions: Extract<WorkerRequest, { type: "applyRedactions" }>["regions"],
) {
  runtime.assertNotCorrupted("apply redactions");
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  // Copy out of WASM linear memory so heap growth during redaction cannot detach the rollback snapshot (#954).
  const beforeBytes = new Uint8Array(runtime.readDocBytes());
  const beforeFields = new Set(redactedFieldNames);
  try {
    const redactedTokens = new Set<string>();
    const result = applyPdfRedactions(
      pdfium,
      docHandle,
      pages,
      regions,
      redactedFieldNames,
      beforeBytes,
      redactedTokens,
    );
    if (result.pagesModified > 0) {
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      const side = scrubRedactedSideCopies(saved, [...redactedTokens]);
      if (side.bytes !== saved) runtime.reloadPdfBytesPreservingState(side.bytes);
      if (side.warnings.length > 0) {
        result.warnings = [...(result.warnings ?? []), ...side.warnings];
      }
      runtime.markDirty();
      runtime.invalidateSearchIndex(regions.map((region) => region.pageIndex));
    }
    return result;
  } catch (err) {
    redactedFieldNames.clear();
    for (const f of beforeFields) redactedFieldNames.add(f);
    try {
      runtime.reloadPdfBytesPreservingState(beforeBytes);
    } catch (rollbackErr) {
      runtime.markCorrupted();
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction failed and the previous document state could not be restored. Reopen the document before saving. (${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)})`,
        { cause: err },
      );
    }
    throw err;
  }
}

function guardRequest(request: WorkerRequest) {
  const current = progressive.guardRequest(request.type);
  if (request.type !== "saveDocument") return current;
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
        redactedFieldNames.clear();
        workerSelf.postMessage({ id: request.id, ok: true, type: "open", document });
        return;
      }
      case "render": {
        await progressive.ensurePageAvail(request.pageIndex, runtime);
        current();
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
        await progressive.ensurePageAvail(request.pageIndex, runtime);
        current();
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
      case "deletePage": {
        const document = executeWorkerDeletePage(runtime, request.pageIndex);
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "rotatePage": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        rotatePdfPage(pdfium, docHandle, request.pageIndex, request.deltaDegrees, pageCount);
        runtime.markDirty();
        const { core, storeHandle } = runtime.requireStore();
        remapStoreAnnotationsForRotatePage(
          core,
          storeHandle,
          request.pageIndex,
          request.deltaDegrees,
        );
        const document = runtime.refreshDocumentInfo();
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "movePage": {
        const { pdfium, docHandle, pageCount } = runtime.requireDoc();
        const { fromIndex, toIndex } = request;
        movePdfPage(pdfium, docHandle, fromIndex, toIndex, pageCount);
        if (fromIndex !== toIndex) {
          runtime.markDirty();
          const { core, storeHandle } = runtime.requireStore();
          remapStoreAnnotationsForMovePage(core, storeHandle, fromIndex, toIndex);
          runtime.invalidateSearchIndex();
        }
        const document = runtime.refreshDocumentInfo();
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "mergeDocument": {
        const document = executeWorkerMergeDocument(runtime, request.bytes);
        workerSelf.postMessage({ id: request.id, ok: true, type: "pageOp", document });
        return;
      }
      case "saveDocument": {
        const options = checkedSaveOptions(request.options);
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const passthrough = resolveSignedPdfSaveBytes(
          runtime.readDocBytes(),
          runtime.isDirty(),
          options,
        );
        if (passthrough) {
          workerSelf.postMessage(
            { id: request.id, ok: true, type: "saveDocument", pdfBytes: passthrough },
            [passthrough],
          );
          return;
        }
        const annotations =
          options?.includeAnnotations === true
            ? listStoreAnnotations(runtime.requireStore().core, runtime.requireStore().storeHandle)
            : [];
        const imgs = await prepareAnnotationImages(annotations);
        current();
        if (runtime.requireDoc().docHandle !== docHandle)
          throw new VellumError("DOCUMENT_NOT_LOADED", "PDF was reloaded while preparing images.");
        const pdfBytes = runWorkerSaveDocument(
          runtime,
          options,
          () =>
            bakeAnnotationsAndSave(
              pdfium,
              docHandle,
              pages,
              annotations,
              options,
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
      case "getFormFields":
      case "setFormFieldValue":
        return;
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
        const result = executeWorkerRedactions(request.regions);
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
        runtime.close();
        progressive.close();
        redactedFieldNames.clear();
        workerSelf.postMessage({ id: request.id, ok: true, type: "close" });
        return;
      }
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
