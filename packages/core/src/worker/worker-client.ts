import type {
  Annotation,
  AnnotationHistoryState,
  RedactionRegion,
  RedactionResult,
} from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { FormFieldDraft } from "../form-builder.js";
import type {
  DocumentInfo,
  FormField,
  ImportXfdfOptions,
  PageLink,
  PageTextContent,
  PdfSignatureReport,
  Rotation,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
} from "../types.js";
import type {
  PdfTextObjectInfo,
  ReplaceTextObjectOptions,
  ReplaceTextObjectResult,
} from "./pdfium-content-edit.js";
import type { TileRenderRequest } from "./pdfium-tile.js";
import type { WorkerRequest, WorkerResponse, WorkerSuccessResponse } from "./protocol.js";
import * as ops from "./worker-client-ops.js";
import {
  createWorkerAbortError,
  prepareTransferableBytes,
  type WorkerCallOptions,
} from "./worker-client-queue.js";
import { PdfWorkerPool, type PoolWorkerLike, type WorkerPoolStats } from "./worker-pool.js";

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
type RequestPayload = DistributiveOmit<WorkerRequest, "id">;

export class PdfWorkerClient {
  private worker: Worker | null = null;
  private pool: PdfWorkerPool<PoolWorkerLike> | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private readonly poolSize: number;
  private requiresReopen = false;
  private docEpoch = 0;

  constructor(options: PdfWorkerClientOptions = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.initTimeoutMs = options.initTimeoutMs ?? options.requestTimeoutMs ?? 120_000;
    this.poolSize = Math.max(1, Math.floor(options.poolSize ?? 1));
  }

  private getPool(): PdfWorkerPool<PoolWorkerLike> {
    if (!this.pool) {
      this.pool = new PdfWorkerPool<PoolWorkerLike>({
        size: this.poolSize,
        createWorker: () => ({}),
      });
    }
    return this.pool;
  }

  cancelPending(tag?: string): number {
    return this.pool?.cancelPending(tag) ?? 0;
  }

  getPoolStats(): WorkerPoolStats {
    return (
      this.pool?.getStats() ?? {
        workerCount: 0,
        busyWorkers: 0,
        pendingCount: 0,
        completedCount: 0,
        cancelledCount: 0,
        fallbackToSingle: true,
      }
    );
  }

  private enqueueRequest(
    payload: RequestPayload,
    options?: WorkerCallOptions,
    transfer: Transferable[] = [],
  ): Promise<WorkerSuccessResponse> {
    if (options?.signal?.aborted) {
      return Promise.reject(createWorkerAbortError());
    }
    return this.getPool().enqueue(
      () => {
        if (options?.signal?.aborted) {
          return Promise.reject(createWorkerAbortError());
        }
        return this.send(payload, transfer);
      },
      {
        priority: options?.priority ?? "normal",
        signal: options?.signal,
        tag: options?.tag ?? payload.type,
      },
    );
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("./pdf-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      const entry = this.pending.get(response.id);
      if (!entry) return;
      if (entry.timer !== null) clearTimeout(entry.timer);
      this.pending.delete(response.id);
      if (response.ok) entry.resolve(response);
      else entry.reject(new VellumError(response.code, response.message));
    };
    worker.onerror = (event) => {
      if (this.worker === worker) this.worker = null;
      worker.terminate?.();
      this.rejectAll(
        new VellumError(
          "WASM_LOAD_FAILED",
          event.message || "PDF worker encountered an unhandled error.",
        ),
      );
    };
    this.worker = worker;
    return worker;
  }

  private send(
    payload: RequestPayload,
    transfer: Transferable[] = [],
  ): Promise<WorkerSuccessResponse> {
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
              if (this.worker === worker) {
                this.worker = null;
              }
              this.requiresReopen = payload.type !== "init";
              worker.terminate?.();
              this.rejectAll(
                new VellumError(
                  "RENDER_FAILED",
                  `PDF worker request "${payload.type}" timed out after ${timeoutMs}ms. Please reopen the document to continue.`,
                ),
              );
            }, timeoutMs)
          : null;
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage(message, transfer);
    });
  }

  async init(wasmBaseUrl: string): Promise<string> {
    const res = await this.send({ type: "init", wasmBaseUrl });
    return res.type === "init" ? res.engineVersion : "unknown";
  }

  async open(
    bytes: Uint8Array,
    fileName: string,
    password?: string,
    transferable = false,
  ): Promise<DocumentInfo> {
    this.docEpoch += 1;
    this.pool?.cancelPending();
    const buffer = prepareTransferableBytes(bytes, transferable);
    const res = await this.send({ type: "open", bytes: buffer, fileName, password }, [buffer]);
    if (res.type !== "open") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for open.");
    }
    return res.document;
  }

  openProgressive(params: Parameters<typeof ops.sendOpenProgressive>[1]) {
    this.docEpoch += 1;
    this.pool?.cancelPending();
    return ops.sendOpenProgressive((p) => this.send(p), params);
  }
  getProgressiveStats() {
    return ops.sendGetProgressiveStats((p) => this.send(p));
  }
  async render(
    pageIndex: number,
    pixelWidth: number,
    pixelHeight: number,
    rotation: Rotation,
    options?: WorkerCallOptions,
  ): Promise<Uint8ClampedArray<ArrayBuffer>> {
    const epoch = this.docEpoch;
    const res = await this.enqueueRequest(
      { type: "render", pageIndex, pixelWidth, pixelHeight, rotation },
      { priority: options?.priority ?? "high", signal: options?.signal, tag: options?.tag },
    );
    if (this.docEpoch !== epoch) throw createWorkerAbortError("Document changed during render");
    if (res.type !== "render") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for render.");
    }
    return new Uint8ClampedArray(res.pixels);
  }

  async renderTile(
    req: TileRenderRequest,
    options?: WorkerCallOptions,
  ): Promise<{
    width: number;
    height: number;
    pixels: Uint8ClampedArray<ArrayBuffer>;
  }> {
    const epoch = this.docEpoch;
    const res = await this.enqueueRequest(
      { type: "renderTile", ...req },
      { priority: options?.priority ?? "high", signal: options?.signal, tag: options?.tag },
    );
    if (this.docEpoch !== epoch) throw createWorkerAbortError("Document changed during renderTile");
    if (res.type !== "renderTile") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for renderTile.");
    }
    return { width: res.width, height: res.height, pixels: new Uint8ClampedArray(res.pixels) };
  }

  async getPageText(pageIndex: number, options?: WorkerCallOptions): Promise<PageTextContent> {
    const res = await this.enqueueRequest({ type: "getPageText", pageIndex }, options);
    if (res.type !== "getPageText") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for getPageText.");
    }
    return res.content;
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const res = await this.send({ type: "search", query, options });
    if (res.type !== "search") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for search.");
    }
    return res.result;
  }

  addAnnotation(annotation: Annotation): Promise<string> {
    return ops.sendAddAnnotation((p) => this.send(p), annotation);
  }
  removeAnnotation(annotationId: string): Promise<boolean> {
    return ops.sendRemoveAnnotation((p) => this.send(p), annotationId);
  }
  updateAnnotation(annotation: Annotation): Promise<boolean> {
    return ops.sendUpdateAnnotation((p) => this.send(p), annotation);
  }
  clearAnnotations(): Promise<boolean> {
    return ops.sendClearAnnotations((p) => this.send(p));
  }
  listAnnotations(): Promise<Annotation[]> {
    return ops.sendListAnnotations((p) => this.send(p));
  }
  undo(): Promise<boolean> {
    return ops.sendUndo((p) => this.send(p));
  }
  redo(): Promise<boolean> {
    return ops.sendRedo((p) => this.send(p));
  }
  getHistoryState(): Promise<AnnotationHistoryState> {
    return ops.sendGetHistoryState((p) => this.send(p));
  }
  exportXfdf(): Promise<string> {
    return ops.sendExportXfdf((p) => this.send(p));
  }
  importXfdf(xfdf: string, options?: ImportXfdfOptions): Promise<number> {
    return ops.sendImportXfdf((p) => this.send(p), xfdf, options);
  }
  exportAnnotationsJson(): Promise<string> {
    return ops.sendExportAnnotationsJson((p) => this.send(p));
  }

  deletePage(pageIndex: number): Promise<DocumentInfo> {
    return ops.sendDeletePage((p) => this.send(p), pageIndex);
  }
  rotatePage(pageIndex: number, deltaDegrees: 90 | 180 | 270): Promise<DocumentInfo> {
    return ops.sendRotatePage((p) => this.send(p), pageIndex, deltaDegrees);
  }
  movePage(fromIndex: number, toIndex: number): Promise<DocumentInfo> {
    return ops.sendMovePage((p) => this.send(p), fromIndex, toIndex);
  }
  mergeDocument(bytes: Uint8Array, fileName?: string): Promise<DocumentInfo> {
    return ops.sendMergeDocument((p, t) => this.send(p, t), bytes, fileName);
  }
  saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    return ops.sendSaveDocument((p) => this.send(p), options);
  }
  async getFormFields(pageIndex: number, options?: WorkerCallOptions): Promise<FormField[]> {
    const res = await this.enqueueRequest({ type: "getFormFields", pageIndex }, options);
    return res.type === "getFormFields" ? res.fields : [];
  }
  setFormFieldValue(pageIndex: number, annotIndex: number, value: string | boolean) {
    return ops.sendSetFormFieldValue((p) => this.send(p), pageIndex, annotIndex, value);
  }
  createFormField(draft: FormFieldDraft): Promise<number> {
    return ops.sendCreateFormField((p) => this.send(p), draft);
  }
  getTextObjects(pageIndex: number): Promise<PdfTextObjectInfo[]> {
    return ops.sendGetTextObjects((p) => this.send(p), pageIndex);
  }
  replaceTextObject(
    pageIndex: number,
    objectIndex: number,
    newText: string,
    options?: ReplaceTextObjectOptions,
  ): Promise<ReplaceTextObjectResult> {
    return ops.sendReplaceTextObject((p) => this.send(p), pageIndex, objectIndex, newText, options);
  }

  async getPageLinks(pageIndex: number, options?: WorkerCallOptions): Promise<PageLink[]> {
    const res = await this.enqueueRequest({ type: "getPageLinks", pageIndex }, options);
    return res.type === "getPageLinks" ? res.links : [];
  }

  extractPages(pageIndices: number[]): Promise<Uint8Array> {
    return ops.sendExtractPages((p) => this.send(p), pageIndices);
  }
  async setLayerVisibility(hiddenObjNums: number[]): Promise<void> {
    await this.send({ type: "setLayerVisibility", hiddenObjNums });
  }
  applyRedactions(regions: RedactionRegion[]): Promise<RedactionResult> {
    return ops.sendApplyRedactions((p) => this.send(p), regions);
  }
  verifySignatures(
    options?: Parameters<typeof ops.sendVerifySignatures>[1],
  ): Promise<PdfSignatureReport> {
    return ops.sendVerifySignatures((p) => this.send(p), options);
  }
  validateCompliance() {
    return ops.sendValidateCompliance((p) => this.send(p));
  }
  optimizeDocument(options?: Parameters<typeof ops.sendOptimizeDocument>[1]) {
    return ops.sendOptimizeDocument((p) => this.send(p), options);
  }
  convertToPdfA2b(options?: Parameters<typeof ops.sendConvertToPdfA2b>[1]) {
    return ops.sendConvertToPdfA2b((p) => this.send(p), options);
  }

  async close(): Promise<void> {
    if (!this.worker) {
      return;
    }
    await this.send({ type: "close" });
  }

  dispose(): void {
    this.pool?.cancelPending();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.rejectAll(new VellumError("DOCUMENT_NOT_LOADED", "PDF worker was terminated."));
  }

  private rejectAll(error: Error): void {
    for (const entry of this.pending.values()) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      entry.reject(error);
    }
    this.pending.clear();
  }
}
