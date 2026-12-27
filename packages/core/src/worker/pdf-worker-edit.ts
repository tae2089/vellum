import { VellumError } from "../errors.js";
import { appendAcroFormFieldsToPdf } from "../form-pdf-writer.js";
import { applyPdfLayerVisibility } from "../pdf-layers.js";
import { assertPdfUnencrypted } from "../pdf-object-parser.js";
import { withEditRollback } from "./edit-rollback.js";
import { extractPageTextObjects, replacePageTextObject } from "./pdfium-content-edit.js";
import { createPdfFormWidget } from "./pdfium-form-builder.js";
import { extractPageFormFields } from "./pdfium-forms.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

export function handleContentEditWorkerRequest(
  runtime: PdfiumRuntime,
  request: WorkerRequest,
): WorkerResponse | null {
  switch (request.type) {
    case "getTextObjects": {
      const { pdfium, docHandle, pages } = runtime.requireDoc();
      const page = pages[request.pageIndex];
      const objects = page
        ? extractPageTextObjects(pdfium, docHandle, request.pageIndex, page.width, page.height)
        : [];
      return { id: request.id, ok: true, type: "getTextObjects", objects };
    }
    case "replaceTextObject": {
      const result = withEditRollback(runtime, "replace text", () => {
        const { pdfium, docHandle } = runtime.requireDoc();
        const res = replacePageTextObject(
          pdfium,
          docHandle,
          request.pageIndex,
          request.objectIndex,
          request.newText,
          request.options,
          runtime.readDocBytes(),
        );
        if (res.replaced) {
          runtime.markDirty();
          runtime.invalidateSearchIndex([request.pageIndex]);
        }
        return res;
      });
      return { id: request.id, ok: true, type: "replaceTextObject", result };
    }
    case "createFormField": {
      const annotIndex = withEditRollback(
        runtime,
        "create form field",
        () => {
          const { pdfium, docHandle, pages } = runtime.requireDoc();
          const p = pages[request.draft.pageIndex];
          if (!p) {
            throw new VellumError(
              "INVALID_PAGE_INDEX",
              `Invalid page index for form field: ${request.draft.pageIndex}`,
            );
          }
          const directIdx = createPdfFormWidget(
            pdfium,
            docHandle,
            request.draft,
            p.width,
            p.height,
          );
          if (directIdx >= 0) {
            runtime.markDirty();
            return directIdx;
          }
          // PDFium build 8230 rejects FPDFPage_CreateAnnot(WIDGET); append incrementally & reload (#420, #470, #471).
          const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
          if (runtime.getPassword() !== undefined) {
            throw new VellumError(
              "PAGE_OPERATION_FAILED",
              "Cannot create new form fields inside an encrypted PDF.",
            );
          }
          assertPdfUnencrypted(saved, "create new form fields");
          const updated = appendAcroFormFieldsToPdf(saved, [request.draft], pages);
          runtime.reloadPdfBytesPreservingState(updated);
          const reopened = runtime.requireDoc();
          const targetPage = reopened.pages[request.draft.pageIndex];
          const fields = targetPage
            ? extractPageFormFields(
                reopened.pdfium,
                reopened.docHandle,
                request.draft.pageIndex,
                targetPage.width,
                targetPage.height,
              )
            : [];
          const created = [...fields].reverse().find((f) => f.name === request.draft.name);
          if (!created) {
            throw new VellumError(
              "PAGE_OPERATION_FAILED",
              `Failed to create form field "${request.draft.name}".`,
            );
          }
          runtime.markDirty();
          return created.annotIndex;
        },
        {
          isPreMutation: (err) => err instanceof VellumError && err.code === "INVALID_PAGE_INDEX",
        },
      );
      return { id: request.id, ok: true, type: "createFormField", annotIndex };
    }
    case "setLayerVisibility": {
      withEditRollback(runtime, "set layer visibility", () => {
        const { pdfium, docHandle } = runtime.requireDoc();
        const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
        const updated = applyPdfLayerVisibility(saved, request.hiddenObjNums);
        runtime.reloadPdfBytesPreservingState(updated);
        runtime.markDirty();
      });
      return { id: request.id, ok: true, type: "setLayerVisibility" };
    }
    default:
      return null;
  }
}
