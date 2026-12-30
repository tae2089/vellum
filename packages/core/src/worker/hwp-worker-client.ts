import type { AssetIntegrityMap } from "../asset-integrity.js";
import { VellumError } from "../errors.js";
import { scriptWorker } from "../script-worker.js";
import type { TrustedTypesPolicyLike } from "../trusted-scripts.js";
import type { DocumentInfo, PageTextContent, SearchOptions, SearchResult } from "../types.js";
import type { HwpEditOperation, HwpEditResult } from "./hwp-edit-ops.js";
import type { HwpExportOptions, HwpExportResult } from "./hwp-export-ops.js";
import type {
  HwpWorkerRequest,
  HwpWorkerResponse,
  HwpWorkerSuccessResponse,
} from "./hwp-protocol.js";

const INIT_TIMEOUT_MS = 45_000;
const REQUEST_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 1_000;

export interface HwpWorkerTimeoutOptions {
  initTimeoutMs?: number;
  requestTimeoutMs?: number;
  closeTimeoutMs?: number;
}

function validTimeout(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 && value <= 2_147_483_647
    ? value
    : fallback;
}

interface PendingRequest {
  type: RequestPayload["type"];
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: HwpWorkerSuccessResponse) => void;
  reject: (reason: unknown) => void;
}

type RequestPayload =
  | { type: "init"; wasmBaseUrl: string; assetIntegrity?: AssetIntegrityMap }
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
  private initTimeoutMs: number;
  private requestTimeoutMs: number;
  private closeTimeoutMs: number;

  constructor(timeouts?: HwpWorkerTimeoutOptions) {
    this.initTimeoutMs = validTimeout(timeouts?.initTimeoutMs, INIT_TIMEOUT_MS);
    this.requestTimeoutMs = validTimeout(timeouts?.requestTimeoutMs, REQUEST_TIMEOUT_MS);
    this.closeTimeoutMs = validTimeout(timeouts?.closeTimeoutMs, CLOSE_TIMEOUT_MS);
  }

  configureTimeouts(timeouts?: HwpWorkerTimeoutOptions): void {
    this.initTimeoutMs = validTimeout(timeouts?.initTimeoutMs, INIT_TIMEOUT_MS);
    this.requestTimeoutMs = validTimeout(timeouts?.requestTimeoutMs, REQUEST_TIMEOUT_MS);
    this.closeTimeoutMs = validTimeout(timeouts?.closeTimeoutMs, CLOSE_TIMEOUT_MS);
  }

  private policy?: TrustedTypesPolicyLike;
  private createWorker(): Worker {
    let worker: Worker;
    try {
      const Worker = scriptWorker(this.policy);
      worker = new Worker(new URL("./hwp-worker.js", import.meta.url), { type: "module" });
    } catch (cause) {
      throw new VellumError("WASM_LOAD_FAILED", "Could not start the HWP Worker.", { cause });
    }
    worker.onmessage = (event: MessageEvent<HwpWorkerResponse>) => {
      if (worker !== this.worker) return;
      const response = event.data;
      const entry = this.pending.get(response.id);
      if (!entry) return;
      this.pending.delete(response.id);
      clearTimeout(entry.timer);
      if (response.ok) {
        entry.resolve(response);
        return;
      }
      const error = new VellumError(response.code, response.message);
      entry.reject(error);
      // An over-limit edit invalidates the live handle. A rejected open only
      // discards a candidate, leaving the previously opened document intact.
      if (entry.type === "edit" && response.code === "HWP_PAGE_LIMIT") {
        this.stop(worker, new VellumError("HWP_REOPEN_REQUIRED", "Reopen the HWP document."));
      }
    };
    worker.onerror = worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      const initializing = Array.from(this.pending.values()).some((entry) => entry.type === "init");
      this.stop(
        worker,
        new VellumError(
          initializing ? "WASM_LOAD_FAILED" : "HWP_REOPEN_REQUIRED",
          "HWP Worker stopped.",
        ),
      );
    };
    this.worker = worker;
    return worker;
  }

  private send(
    payload: RequestPayload,
    transfer: Transferable[] = [],
  ): Promise<HwpWorkerSuccessResponse> {
    // Only init may create a Worker. An edit or export has no safe replay point.
    const worker = this.worker ?? (payload.type === "init" ? this.createWorker() : null);
    if (!worker) throw new VellumError("HWP_REOPEN_REQUIRED", "Reopen the HWP document.");
    const id = this.nextId++;
    const message = { ...payload, id } as HwpWorkerRequest;
    const { type } = payload;
    const timeoutMs =
      type === "init"
        ? this.initTimeoutMs
        : type === "close"
          ? this.closeTimeoutMs
          : this.requestTimeoutMs;
    return new Promise<HwpWorkerSuccessResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.stop(
          worker,
          new VellumError(
            type === "init" ? "HWP_INIT_TIMEOUT" : "HWP_REQUEST_TIMEOUT",
            `HWP ${type} timed out after ${timeoutMs}ms.`,
            { details: { operation: type, timeoutMs } },
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { type, timer, resolve, reject });
      try {
        worker.postMessage(message, transfer);
      } catch (cause) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new VellumError(
            type === "init" ? "WASM_LOAD_FAILED" : "PAGE_OPERATION_FAILED",
            "HWP request could not be sent.",
            { cause },
          ),
        );
      }
    });
  }

  async init(
    wasmBaseUrl: string,
    policy?: TrustedTypesPolicyLike,
    assetIntegrity?: AssetIntegrityMap,
  ): Promise<string> {
    if (this.worker && this.policy !== policy)
      throw new VellumError("WASM_LOAD_FAILED", "The Worker script policy has changed.");
    this.policy = policy;
    const res = await this.send({
      type: "init",
      wasmBaseUrl,
      ...(assetIntegrity && { assetIntegrity }),
    });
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
      this.stop(this.worker, new VellumError("DOCUMENT_NOT_LOADED", "HWP Worker was terminated."));
    }
  }

  private stop(worker: Worker, error: VellumError): void {
    if (worker !== this.worker) return;
    this.worker = null;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}
