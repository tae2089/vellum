import { toVellumError } from "../errors.js";
import type { HwpWorkerRequest, HwpWorkerResponse } from "./hwp-protocol.js";
import { HwpRuntime } from "./hwp-runtime.js";
import { acceptScriptPolicy } from "./script-approval.js";

interface WorkerScope {
  onmessage: ((event: MessageEvent<HwpWorkerRequest>) => void) | null;
  postMessage(message: HwpWorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = self as unknown as WorkerScope;
const runtime = new HwpRuntime();

async function handleRequest(request: HwpWorkerRequest): Promise<void> {
  try {
    switch (request.type) {
      case "init": {
        const engineVersion = await runtime.init(request.wasmBaseUrl, request.assetIntegrity);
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
      case "renderSvg": {
        const svg = runtime.renderPageSvg(request.pageIndex);
        workerSelf.postMessage({ id: request.id, ok: true, type: "renderSvg", svg });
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
      case "edit": {
        const result = runtime.applyEdit(request.command);
        workerSelf.postMessage({ id: request.id, ok: true, type: "edit", result });
        return;
      }
      case "export": {
        const result = runtime.exportDocument(request.options);
        const transfer = [result.bytes.buffer as ArrayBuffer];
        workerSelf.postMessage({ id: request.id, ok: true, type: "export", result }, transfer);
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
  if (acceptScriptPolicy(event)) return;
  void handleRequest(event.data);
};
