import { VellumError } from "../errors.js";
import type { DocumentInfo, PageTextContent, SearchOptions, SearchResult } from "../types.js";
import type { HwpEditOperation, HwpEditResult } from "./hwp-edit-ops.js";
import type { HwpExportOptions, HwpExportResult } from "./hwp-export-ops.js";
import type {
  HwpWorkerRequest,
  HwpWorkerResponse,
  HwpWorkerSuccessResponse,
} from "./hwp-protocol.js";

interface PendingRequest {
  resolve: (value: HwpWorkerSuccessResponse) => void;
  reject: (reason: unknown) => void;
}

type RequestPayload =
  | { type: "init"; wasmBaseUrl: string }
  | { type: "open"; bytes: ArrayBuffer; fileName: string; password?: string }
  | { type: "renderSvg"; pageIndex: number }
  | { type: "getPageText"; pageIndex: number }
  | { type: "search"; query: string; options?: SearchOptions }
  | { type: "edit"; command: HwpEditOperation }
  | { type: "export"; options: HwpExportOptions }
  | { type: "close" };

export class HwpWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }
    const worker = new Worker(new URL("./hwp-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<HwpWorkerResponse>) => {
      const response = event.data;
      const entry = this.pending.get(response.id);
      if (!entry) {
        return;
      }
      this.pending.delete(response.id);
      if (response.ok) {
        entry.resolve(response);
      } else {
        entry.reject(new VellumError(response.code, response.message));
      }
    };
    worker.onerror = (event) => {
      if (this.worker === worker) {
        this.worker = null;
      }
      worker.terminate?.();
      const error = new VellumError(
        "WASM_LOAD_FAILED",
        event.message || "HWP worker encountered an unhandled error.",
      );
      this.rejectAll(error);
    };
    this.worker = worker;
    return worker;
  }

  private send(
    payload: RequestPayload,
    transfer: Transferable[] = [],
  ): Promise<HwpWorkerSuccessResponse> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const message = { ...payload, id } as HwpWorkerRequest;
    return new Promise<HwpWorkerSuccessResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage(message, transfer);
    });
  }

  async init(wasmBaseUrl: string): Promise<string> {
    const res = await this.send({ type: "init", wasmBaseUrl });
    return res.type === "init" ? res.engineVersion : "unknown";
  }

  async open(bytes: Uint8Array, fileName: string, password?: string): Promise<DocumentInfo> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const res = await this.send({ type: "open", bytes: copy.buffer, fileName, password }, [
      copy.buffer,
    ]);
    if (res.type !== "open") {
      throw new VellumError("UNKNOWN", "Unexpected HWP worker response for open.");
    }
    return res.document;
  }

  async renderPageSvg(pageIndex: number): Promise<string> {
    const res = await this.send({ type: "renderSvg", pageIndex });
    if (res.type !== "renderSvg") {
      throw new VellumError("RENDER_FAILED", "Unexpected HWP worker response for renderSvg.");
    }
    return res.svg;
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const res = await this.send({ type: "getPageText", pageIndex });
    if (res.type !== "getPageText") {
      throw new VellumError("UNKNOWN", "Unexpected HWP worker response for getPageText.");
    }
    return res.content;
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const res = await this.send({ type: "search", query, options });
    if (res.type !== "search") {
      throw new VellumError("UNKNOWN", "Unexpected HWP worker response for search.");
    }
    return res.result;
  }

  async applyEdit(command: HwpEditOperation): Promise<HwpEditResult> {
    const res = await this.send({ type: "edit", command });
    if (res.type !== "edit") {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected HWP worker response for edit.");
    }
    return res.result;
  }

  async exportDocument(options: HwpExportOptions): Promise<HwpExportResult> {
    const res = await this.send({ type: "export", options });
    if (res.type !== "export") {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected HWP worker response for export.");
    }
    return res.result;
  }

  async close(): Promise<void> {
    if (!this.worker) {
      return;
    }
    await this.send({ type: "close" });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.rejectAll(new VellumError("DOCUMENT_NOT_LOADED", "HWP worker was terminated."));
  }

  private rejectAll(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }
}
