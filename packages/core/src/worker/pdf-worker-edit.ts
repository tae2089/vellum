import { VellumError } from "../errors.js";
import { appendAcroFormFieldsToPdf } from "../form-pdf-writer.js";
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
      const { pdfium, docHandle } = runtime.requireDoc();
      const result = replacePageTextObject(
        pdfium,
        docHandle,
        request.pageIndex,
        request.objectIndex,
        request.newText,
        request.options,
      );
      if (result.replaced) {
        runtime.invalidateSearchIndex([request.pageIndex]);
      }
      return { id: request.id, ok: true, type: "replaceTextObject", result };
    }
    case "createFormField": {
      const { pdfium, docHandle, pages } = runtime.requireDoc();
      const p = pages[request.draft.pageIndex];
      if (!p) {
        throw new VellumError(
          "INVALID_PAGE_INDEX",
          `Invalid page index for form field: ${request.draft.pageIndex}`,
        );
      }
      const directIdx = createPdfFormWidget(pdfium, docHandle, request.draft, p.width, p.height);
      if (directIdx >= 0) {
        return { id: request.id, ok: true, type: "createFormField", annotIndex: directIdx };
      }
      // PDFium build 8230 rejects FPDFPage_CreateAnnot(WIDGET); append incrementally & reload (#420).
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      const updated = appendAcroFormFieldsToPdf(saved, [request.draft], pages);
      runtime.open(updated, "document.pdf", runtime.getPassword());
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
      return { id: request.id, ok: true, type: "createFormField", annotIndex: created.annotIndex };
    }
    default:
      return null;
  }
}
