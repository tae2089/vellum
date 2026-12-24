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
  PageLink,
  PageTextContent,
  PdfSignatureReport,
  Rotation,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
} from "../types.js";
import type { TileRenderRequest } from "./pdfium-tile.js";
import type { WorkerRequest, WorkerResponse, WorkerSuccessResponse } from "./protocol.js";

interface PendingRequest {
  resolve: (value: WorkerSuccessResponse) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_WORKER_TIMEOUT_MS = 30_000;

type RequestPayload =
  | { type: "init"; wasmBaseUrl: string }
  | { type: "open"; bytes: ArrayBuffer; fileName: string; password?: string }
  | {
      type: "render";
      pageIndex: number;
      pixelWidth: number;
      pixelHeight: number;
      rotation: Rotation;
    }
  | ({ type: "renderTile" } & TileRenderRequest)
  | { type: "getPageText"; pageIndex: number }
  | { type: "search"; query: string; options?: SearchOptions }
  | { type: "addAnnotation"; annotation: Annotation }
  | { type: "removeAnnotation"; annotationId: string }
  | { type: "updateAnnotation"; annotation: Annotation }
  | { type: "clearAnnotations" }
  | { type: "listAnnotations" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "getHistoryState" }
  | { type: "exportXfdf" }
  | { type: "importXfdf"; xfdf: string }
  | { type: "exportAnnotationsJson" }
  | { type: "deletePage"; pageIndex: number }
  | { type: "rotatePage"; pageIndex: number; deltaDegrees: 90 | 180 | 270 }
  | { type: "movePage"; fromIndex: number; toIndex: number }
  | { type: "mergeDocument"; bytes: ArrayBuffer; fileName?: string }
  | { type: "saveDocument"; options?: SaveDocumentOptions }
  | { type: "applyRedactions"; regions: RedactionRegion[] }
  | { type: "getFormFields"; pageIndex: number }
  | { type: "setFormFieldValue"; pageIndex: number; annotIndex: number; value: string | boolean }
  | { type: "createFormField"; draft: FormFieldDraft }
  | { type: "getPageLinks"; pageIndex: number }
  | { type: "extractPages"; pageIndices: number[] }
  | { type: "verifySignatures" }
  | { type: "close" };

export class PdfWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private readonly requestTimeoutMs: number;

  constructor(options: { requestTimeoutMs?: number } = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  }

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }
    const worker = new Worker(new URL("./pdf-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      const entry = this.pending.get(response.id);
      if (!entry) {
        return;
      }
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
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
        event.message || "PDF worker encountered an unhandled error.",
      );
      this.rejectAll(error);
    };
    this.worker = worker;
    return worker;
  }

  private send(
    payload: RequestPayload,
    transfer: Transferable[] = [],
  ): Promise<WorkerSuccessResponse> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    const message = { ...payload, id } as WorkerRequest;
    return new Promise<WorkerSuccessResponse>((resolve, reject) => {
      const timer =
        this.requestTimeoutMs > 0
          ? setTimeout(() => {
              if (this.worker === worker) {
                this.worker = null;
              }
              worker.terminate?.();
              this.rejectAll(
                new VellumError(
                  "RENDER_FAILED",
                  `PDF worker request timed out after ${this.requestTimeoutMs}ms.`,
                ),
              );
            }, this.requestTimeoutMs)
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

  async importXfdf(xfdf: string): Promise<number> {
    const res = await this.send({ type: "importXfdf", xfdf });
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

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    const res = await this.send({ type: "getPageLinks", pageIndex });
    return res.type === "getPageLinks" ? res.links : [];
  }

  async extractPages(pageIndices: number[]): Promise<Uint8Array> {
    const res = await this.send({ type: "extractPages", pageIndices });
    if (res.type !== "extractPages") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Unexpected worker response for extractPages.",
      );
    }
    return new Uint8Array(res.pdfBytes);
  }

  async applyRedactions(regions: RedactionRegion[]): Promise<RedactionResult> {
    const res = await this.send({ type: "applyRedactions", regions });
    if (res.type !== "applyRedactions") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Unexpected worker response for applyRedactions.",
      );
    }
    return res.result;
  }

  async verifySignatures(): Promise<PdfSignatureReport> {
    const res = await this.send({ type: "verifySignatures" });
    if (res.type !== "verifySignatures") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for verifySignatures.");
    }
    return res.report;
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
