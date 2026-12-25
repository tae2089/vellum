import { toVellumError, VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { inspectPdfEncryption } from "../pdf-encryption-inspect.js";
import { hasTrailerEncryptEntry } from "../pdf-object-parser.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { OutlineItem } from "../types.js";
import {
  listStoreAnnotations,
  remapStoreAnnotationsForDeletePage,
  remapStoreAnnotationsForMovePage,
  remapStoreAnnotationsForRotatePage,
} from "./annotation-store-bridge.js";
import { ensureAcroFormInPdf } from "./pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { handleAnnotationWorkerRequest } from "./pdf-worker-annot.js";
import { handleContentEditWorkerRequest } from "./pdf-worker-edit.js";
import { handlePdfWorkerOffloadOp } from "./pdf-worker-ops.js";
import {
  decryptToPlainBytes,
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
const redactedFieldNames = new Set<string>();

function finalizeEncryptedMerge(
  pdfium: import("./pdfium-types.js").PdfiumModule,
  docHandle: number,
  saved: Uint8Array,
  originalBytes: Uint8Array,
  combinedOutlines: OutlineItem[],
): Uint8Array {
  const origEnc = inspectPdfEncryption(originalBytes);
  const pwd = runtime.getPassword();
  if (!pwd) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot merge outline/metadata into an owner-password-only encrypted PDF without losing security restrictions.",
    );
  }
  const plainSaved = decryptToPlainBytes(pdfium, docHandle, saved, pwd);
  let plainMerged = ensureAcroFormInPdf(plainSaved);
  if (combinedOutlines.length > 0) {
    plainMerged = injectOutlinesIntoPdf(plainMerged, combinedOutlines);
  }
  return encryptPdfBytes(plainMerged, {
    userPassword: pwd,
    algorithm: origEnc?.algorithm ?? "rc4-128",
    permissions: origEnc?.permissions,
  }).bytes;
}

function runMergeDocument(bytes: ArrayBuffer) {
  const { pdfium, docHandle, pageCount } = runtime.requireDoc();
  const originalBytes = runtime.readDocBytes();
  const isEncrypted = hasTrailerEncryptEntry(decodeRawLatin1(originalBytes));
  try {
    const firstBm = pdfium._FPDFBookmark_GetFirstChild(docHandle, 0);
    const destOutlines = firstBm ? collectOutline(pdfium, docHandle, firstBm) : [];
    const srcOutlines = mergePdfDocument(pdfium, docHandle, new Uint8Array(bytes), pageCount);
    const combinedOutlines = [...destOutlines, ...srcOutlines];
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    if (isEncrypted) {
      if (combinedOutlines.length > 0) {
        const reEncrypted = finalizeEncryptedMerge(
          pdfium,
          docHandle,
          saved,
          originalBytes,
          combinedOutlines,
        );
        runtime.reloadPdfBytesPreservingState(reEncrypted);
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
    runtime.reloadPdfBytesPreservingState(originalBytes);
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

async function handleRequest(request: WorkerRequest): Promise<void> {
  try {
    const annotRes = handleAnnotationWorkerRequest(runtime, request);
    if (annotRes) {
      workerSelf.postMessage(annotRes);
      return;
    }
    const editRes = handleContentEditWorkerRequest(runtime, request);
    if (editRes) {
      workerSelf.postMessage(editRes);
      return;
    }
    const formRes = runFormFieldOp(request);
    if (formRes) {
      workerSelf.postMessage(formRes);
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
        const result = applyPdfRedactions(
          pdfium,
          docHandle,
          pages,
          request.regions,
          redactedFieldNames,
          runtime.readDocBytes(),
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
