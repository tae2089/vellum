import { toVellumError } from "../errors.js";
import { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = self as unknown as WorkerScope;
const runtime = new PdfiumRuntime();

async function handleRequest(request: WorkerRequest): Promise<void> {
  try {
    switch (request.type) {
      case "init": {
        const engineVersion = await runtime.init(request.wasmBaseUrl);
        workerSelf.postMessage({ id: request.id, ok: true, type: "init", engineVersion });
        return;
      }
      case "open": {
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
      case "exportXfdf": {
        const xfdf = runtime.exportXfdf();
        workerSelf.postMessage({ id: request.id, ok: true, type: "exportXfdf", xfdf });
        return;
      }
      case "close": {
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
