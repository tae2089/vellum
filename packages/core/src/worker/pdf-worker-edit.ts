import { extractPageTextObjects, replacePageTextObject } from "./pdfium-content-edit.js";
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
    default:
      return null;
  }
}
