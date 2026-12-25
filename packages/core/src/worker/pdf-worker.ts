import { toVellumError } from "../errors.js";
import { hasTrailerEncryptEntry } from "../pdf-object-parser.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  listStoreAnnotations,
  remapStoreAnnotationsForDeletePage,
  remapStoreAnnotationsForMovePage,
  remapStoreAnnotationsForRotatePage,
} from "./annotation-store-bridge.js";
import { pruneOrphanAcroFormFields } from "./pdf-form-prune.js";
import { ensureAcroFormInPdf } from "./pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { handleAnnotationWorkerRequest } from "./pdf-worker-annot.js";
import { handleContentEditWorkerRequest } from "./pdf-worker-edit.js";
import { handlePdfWorkerOffloadOp } from "./pdf-worker-ops.js";
import { WorkerProgressiveController } from "./pdf-worker-progressive.js";
import {
  finalizeEncryptedMergeBytes,
  resolveSignedPdfSaveBytes,
  runWorkerSaveDocument,
} from "./pdf-worker-save.js";
import { prepareAnnotationImages } from "./pdfium-annot-appearance.js";
import { bakeAnnotationsAndSave } from "./pdfium-annot-export.js";
import { extractPageFormFields, updatePageFormFieldValue } from "./pdfium-forms.js";
import { extractPageLinks } from "./pdfium-links.js";
import { collectOutline } from "./pdfium-outline.js";
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfDocument,
  movePdfPage,
  rotatePdfPage,
  savePdfDocument,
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
const progressive = new WorkerProgressiveController();
const redactedFieldNames = new Set<string>();

function runDeletePage(pageIndex: number) {
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  deletePdfPage(pdfium, docHandle, pageIndex, pageCount);
  const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const pruned = pruneOrphanAcroFormFields(saved);
  if (pruned !== saved) runtime.reloadPdfBytesPreservingState(pruned);
  runtime.markDirty();
  const { core, storeHandle } = runtime.requireStore();
  remapStoreAnnotationsForDeletePage(core, storeHandle, pageIndex);
  runtime.invalidateSearchIndex();
  return runtime.refreshDocumentInfo();
}

function runMergeDocument(bytes: ArrayBuffer) {
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  // Snapshot LIVE document bytes (including applied redactions/page deletions/edits) before merge (#681).
  const preMergeBytes = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const isEncrypted = hasTrailerEncryptEntry(decodeRawLatin1(preMergeBytes));
  let mutated = false;
  try {
    const firstBm = pdfium._FPDFBookmark_GetFirstChild(docHandle, 0);
    const destOutlines = firstBm ? collectOutline(pdfium, docHandle, firstBm) : [];
    const srcOutlines = mergePdfDocument(pdfium, docHandle, new Uint8Array(bytes), pageCount);
    mutated = true;
    const combinedOutlines = [...destOutlines, ...srcOutlines];
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    if (isEncrypted) {
      if (combinedOutlines.length > 0) {
        const reEnc = finalizeEncryptedMergeBytes(
          pdfium,
          docHandle,
          saved,
          preMergeBytes,
          runtime.getPassword(),
          combinedOutlines,
          ensureAcroFormInPdf,
        );
        runtime.reloadPdfBytesPreservingState(reEnc);
      }
    } else {
      let merged = ensureAcroFormInPdf(saved);
      if (combinedOutlines.length > 0) merged = injectOutlinesIntoPdf(merged, combinedOutlines);
      if (merged !== saved) runtime.reloadPdfBytesPreservingState(merged);
    }
    runtime.markDirty();
    runtime.invalidateSearchIndex();
    return runtime.refreshDocumentInfo();
  } catch (err) {
    if (mutated) runtime.reloadPdfBytesPreservingState(preMergeBytes);
    throw err;
  }
}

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
  return (
    handleAnnotationWorkerRequest(runtime, request) ??
    handleContentEditWorkerRequest(runtime, request) ??
    runFormFieldOp(request) ??
    (await progressive.handleRequest(runtime, request, () => redactedFieldNames.clear()))
  );
}

async function handleRequest(request: WorkerRequest): Promise<void> {
  try {
    const subRes = await dispatchSubHandlers(request);
    if (subRes) {
      workerSelf.postMessage(subRes);
      return;
    }
    await progressive.maybeMaterialize(runtime, request.type);

    switch (request.type) {
      case "init": {
        const engineVersion = await runtime.init(request.wasmBaseUrl);
        workerSelf.postMessage({ id: request.id, ok: true, type: "init", engineVersion });
        return;
      }
      case "open": {
        progressive.close();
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
        await progressive.ensurePageAvail(request.pageIndex);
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
        await progressive.ensurePageAvail(request.pageIndex);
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
        await progressive.ensurePageAvail(request.pageIndex);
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
        const document = runDeletePage(request.pageIndex);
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
        const document = runMergeDocument(request.bytes);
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
        const { pdfium, docHandle, pages } = runtime.requireDoc();
        const beforeBytes = runtime.readDocBytes();
        const beforeFields = new Set(redactedFieldNames);
        try {
          const result = applyPdfRedactions(
            pdfium,
            docHandle,
            pages,
            request.regions,
            redactedFieldNames,
            beforeBytes,
          );
          if (result.pagesModified > 0) {
            runtime.markDirty();
            runtime.invalidateSearchIndex(request.regions.map((region) => region.pageIndex));
          }
          workerSelf.postMessage({ id: request.id, ok: true, type: "applyRedactions", result });
        } catch (err) {
          redactedFieldNames.clear();
          for (const f of beforeFields) redactedFieldNames.add(f);
          runtime.reloadPdfBytesPreservingState(beforeBytes);
          throw err;
        }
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
        progressive.close();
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
