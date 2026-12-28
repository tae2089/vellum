import { VellumError } from "../errors.js";
import { scriptWorker } from "../script-worker.js";
import type { TrustedTypesPolicyLike } from "../trusted-scripts.js";
import { withDisplaySizes } from "./display-page-sizes.js";
import type { WorkerRequest, WorkerResponse, WorkerSuccessResponse } from "./protocol.js";

interface PendingRequest {
  resolve: (value: WorkerSuccessResponse) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface PdfWorkerClientOptions {
  requestTimeoutMs?: number;
  initTimeoutMs?: number;
  poolSize?: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type RequestPayload = DistributiveOmit<WorkerRequest, "id">;

/** Each session owns its pending replies and any work awaiting pool dispatch. */
export class PdfWorkerTransport {
  session: { failure?: VellumError } = {};
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private requiresReopen = false;
  private initialized = false;

  constructor(
    options: PdfWorkerClientOptions,
    private readonly onAbort: (reason: VellumError) => void,
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.initTimeoutMs = options.initTimeoutMs ?? options.requestTimeoutMs ?? 120_000;
  }

  private abort(): void {
    const failure = new VellumError("PDF_WORKER_ABORTED", "PDF WASM stopped. Reopen the document.");
    this.session.failure = failure;
    this.stop(failure);
    this.onAbort(failure);
  }

  private stop(error: VellumError): void {
    const worker = this.worker;
    this.worker = null;
    this.initialized = false;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate?.();
    }
    for (const entry of this.pending.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private policy?: TrustedTypesPolicyLike;
  setScriptPolicy(policy?: TrustedTypesPolicyLike): void {
    if (this.worker && this.policy !== policy) {
      throw new VellumError("WASM_LOAD_FAILED", "The Worker script policy has changed.");
    }
    this.policy = policy;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const Worker = scriptWorker(this.policy);
    const worker = new Worker(new URL("./pdf-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (worker !== this.worker) return;
      const response = event.data;
      // An asynchronous abort may have no corresponding request ID.
      if (!response.ok && response.code === "PDF_WORKER_ABORTED") return this.abort();
      const entry = this.pending.get(response.id);
      if (!entry) return;
      if (entry.timer !== null) clearTimeout(entry.timer);
      this.pending.delete(response.id);
      if (response.ok) {
        if (response.type === "init") this.initialized = true;
        entry.resolve(withDisplaySizes(response));
      } else
        entry.reject(
          new VellumError(response.code, response.message, { details: response.details }),
        );
    };
    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      if (this.initialized) return this.abort();
      this.stop(
        new VellumError(
          "WASM_LOAD_FAILED",
          event.message || "PDF worker encountered an unhandled error.",
        ),
      );
    };
    this.worker = worker;
    return worker;
  }

  send(payload: RequestPayload, transfer: Transferable[] = []): Promise<WorkerSuccessResponse> {
    if (this.session.failure) {
      if (payload.type !== "init") return Promise.reject(this.session.failure);
      this.session = {};
    }
    if (payload.type === "init" || payload.type === "open") {
      this.requiresReopen = false;
    } else if (this.requiresReopen) {
      return Promise.reject(
        new VellumError(
          "DOCUMENT_NOT_LOADED",
          "PDF worker timed out and was restarted. Please reopen the document to continue.",
        ),
      );
    }
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const message = { ...payload, id } as WorkerRequest;
    const timeoutMs =
      payload.type === "init" || payload.type === "open" || payload.type === "openProgressive"
        ? Math.max(this.initTimeoutMs, this.requestTimeoutMs)
        : this.requestTimeoutMs;
    return new Promise<WorkerSuccessResponse>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (this.worker !== worker || !this.pending.has(id)) return;
              this.requiresReopen = payload.type !== "init";
              this.stop(
                new VellumError(
                  "RENDER_FAILED",
                  `PDF worker request "${payload.type}" timed out after ${timeoutMs}ms. Please reopen the document to continue.`,
                ),
              );
            }, timeoutMs)
          : null;
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage(message, transfer);
      } catch (error) {
        if (timer !== null) clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async close() {
    if (this.worker) await this.send({ type: "close" });
  }

  dispose() {
    this.session.failure ??= new VellumError("DOCUMENT_NOT_LOADED", "PDF worker was terminated.");
    this.stop(this.session.failure);
  }
}
