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
import {
  sendApplyRedactions,
  sendConvertToPdfA2b,
  sendExtractPages,
  sendOptimizeDocument,
  sendValidateCompliance,
  sendVerifySignatures,
} from "./worker-client-ops.js";

interface PendingRequest {
  resolve: (value: WorkerSuccessResponse) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface PdfWorkerClientOptions {
  requestTimeoutMs?: number;
  initTimeoutMs?: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type RequestPayload = DistributiveOmit<WorkerRequest, "id">;

export class PdfWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private requiresReopen = false;

  constructor(options: PdfWorkerClientOptions = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.initTimeoutMs = options.initTimeoutMs ?? options.requestTimeoutMs ?? 120_000;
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
      payload.type === "init" || payload.type === "open"
        ? this.initTimeoutMs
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

  async open(bytes: Uint8Array, fileName: string, password?: string): Promise<DocumentInfo> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const res = await this.send({ type: "open", bytes: copy.buffer, fileName, password }, [
      copy.buffer,
    ]);
    if (res.type !== "open") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for open.");
    }
    return res.document;
  }

  async render(
    pageIndex: number,
    pixelWidth: number,
    pixelHeight: number,
    rotation: Rotation,
  ): Promise<Uint8ClampedArray<ArrayBuffer>> {
    const res = await this.send({ type: "render", pageIndex, pixelWidth, pixelHeight, rotation });
    if (res.type !== "render") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for render.");
    }
    return new Uint8ClampedArray(res.pixels);
  }

  async renderTile(req: TileRenderRequest): Promise<{
    width: number;
    height: number;
    pixels: Uint8ClampedArray<ArrayBuffer>;
  }> {
    const res = await this.send({ type: "renderTile", ...req });
    if (res.type !== "renderTile") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for renderTile.");
    }
    return { width: res.width, height: res.height, pixels: new Uint8ClampedArray(res.pixels) };
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const res = await this.send({ type: "getPageText", pageIndex });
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

  async addAnnotation(annotation: Annotation): Promise<string> {
    const res = await this.send({ type: "addAnnotation", annotation });
    if (res.type !== "addAnnotation") {
      throw new VellumError("ANNOTATION_FAILED", "Unexpected worker response for addAnnotation.");
    }
    return res.annotationId;
  }

  async removeAnnotation(annotationId: string): Promise<boolean> {
    const res = await this.send({ type: "removeAnnotation", annotationId });
    return res.type === "removeAnnotation" ? res.changed : false;
  }

  async updateAnnotation(annotation: Annotation): Promise<boolean> {
    const res = await this.send({ type: "updateAnnotation", annotation });
    return res.type === "updateAnnotation" ? res.changed : false;
  }

  async clearAnnotations(): Promise<boolean> {
    const res = await this.send({ type: "clearAnnotations" });
    return res.type === "clearAnnotations" ? res.changed : false;
  }

  async listAnnotations(): Promise<Annotation[]> {
    const res = await this.send({ type: "listAnnotations" });
    return res.type === "listAnnotations" ? res.annotations : [];
  }

  async undo(): Promise<boolean> {
    const res = await this.send({ type: "undo" });
    return res.type === "undo" ? res.changed : false;
  }

  async redo(): Promise<boolean> {
    const res = await this.send({ type: "redo" });
    return res.type === "redo" ? res.changed : false;
  }

  async getHistoryState(): Promise<AnnotationHistoryState> {
    const res = await this.send({ type: "getHistoryState" });
    return res.type === "getHistoryState" ? res.history : { canUndo: false, canRedo: false };
  }

  async exportXfdf(): Promise<string> {
    const res = await this.send({ type: "exportXfdf" });
    return res.type === "exportXfdf" ? res.xfdf : "";
  }

  async importXfdf(xfdf: string, options?: ImportXfdfOptions): Promise<number> {
    const res = await this.send({ type: "importXfdf", xfdf, mode: options?.mode });
    if (res.type !== "importXfdf") {
      throw new VellumError("XFDF_IMPORT_FAILED", "Unexpected worker response for importXfdf.");
    }
    return res.count;
  }

  async exportAnnotationsJson(): Promise<string> {
    const res = await this.send({ type: "exportAnnotationsJson" });
    return res.type === "exportAnnotationsJson" ? res.json : "[]";
  }

  async deletePage(pageIndex: number): Promise<DocumentInfo> {
    const res = await this.send({ type: "deletePage", pageIndex });
    if (res.type !== "pageOp") {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for deletePage.");
    }
    return res.document;
  }

  async rotatePage(pageIndex: number, deltaDegrees: 90 | 180 | 270): Promise<DocumentInfo> {
    const res = await this.send({ type: "rotatePage", pageIndex, deltaDegrees });
    if (res.type !== "pageOp") {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for rotatePage.");
    }
    return res.document;
  }

  async movePage(fromIndex: number, toIndex: number): Promise<DocumentInfo> {
    const res = await this.send({ type: "movePage", fromIndex, toIndex });
    if (res.type !== "pageOp") {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for movePage.");
    }
    return res.document;
  }

  async mergeDocument(bytes: Uint8Array, fileName?: string): Promise<DocumentInfo> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const res = await this.send({ type: "mergeDocument", bytes: copy.buffer, fileName }, [
      copy.buffer,
    ]);
    if (res.type !== "pageOp") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Unexpected worker response for mergeDocument.",
      );
    }
    return res.document;
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    const res = await this.send({ type: "saveDocument", options });
    if (res.type !== "saveDocument") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Unexpected worker response for saveDocument.",
      );
    }
    return new Uint8Array(res.pdfBytes);
  }

  async getFormFields(pageIndex: number): Promise<FormField[]> {
    const res = await this.send({ type: "getFormFields", pageIndex });
    return res.type === "getFormFields" ? res.fields : [];
  }

  async setFormFieldValue(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
  ): Promise<boolean> {
    const res = await this.send({ type: "setFormFieldValue", pageIndex, annotIndex, value });
    return res.type === "setFormFieldValue" ? res.updated : false;
  }

  async createFormField(draft: FormFieldDraft): Promise<number> {
    const res = await this.send({ type: "createFormField", draft });
    return res.type === "createFormField" ? res.annotIndex : -1;
  }

  async getTextObjects(pageIndex: number): Promise<PdfTextObjectInfo[]> {
    const res = await this.send({ type: "getTextObjects", pageIndex });
    return res.type === "getTextObjects" ? res.objects : [];
  }

  async replaceTextObject(
    pageIndex: number,
    objectIndex: number,
    newText: string,
    options?: ReplaceTextObjectOptions,
  ): Promise<ReplaceTextObjectResult> {
    const res = await this.send({
      type: "replaceTextObject",
      pageIndex,
      objectIndex,
      newText,
      options,
    });
    return res.type === "replaceTextObject"
      ? res.result
      : { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    const res = await this.send({ type: "getPageLinks", pageIndex });
    return res.type === "getPageLinks" ? res.links : [];
  }

  extractPages(pageIndices: number[]): Promise<Uint8Array> {
    return sendExtractPages((p) => this.send(p), pageIndices);
  }
  async setLayerVisibility(hiddenObjNums: number[]): Promise<void> {
    await this.send({ type: "setLayerVisibility", hiddenObjNums });
  }
  applyRedactions(regions: RedactionRegion[]): Promise<RedactionResult> {
    return sendApplyRedactions((p) => this.send(p), regions);
  }
  verifySignatures(
    options?: Parameters<typeof sendVerifySignatures>[1],
  ): Promise<PdfSignatureReport> {
    return sendVerifySignatures((p) => this.send(p), options);
  }
  validateCompliance() {
    return sendValidateCompliance((p) => this.send(p));
  }
  optimizeDocument(options?: Parameters<typeof sendOptimizeDocument>[1]) {
    return sendOptimizeDocument((p) => this.send(p), options);
  }
  convertToPdfA2b(options?: Parameters<typeof sendConvertToPdfA2b>[1]) {
    return sendConvertToPdfA2b((p) => this.send(p), options);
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
