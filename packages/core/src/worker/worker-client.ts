import type {
  Annotation,
  AnnotationHistoryState,
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionResult,
} from "../annotation-types.js";
import type { AssetIntegrityMap } from "../asset-integrity.js";
import { VellumError } from "../errors.js";
import type { FontIntegrity } from "../fonts/font-integrity.js";
import type { FormFieldDraft } from "../form-builder.js";
import { checkedSaveOptions } from "../save-options.js";
import type { TrustedTypesPolicyLike } from "../trusted-scripts.js";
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
import {
  type PdfWorkerClientOptions,
  PdfWorkerTransport,
  type RequestPayload,
} from "./pdf-worker-transport.js";
import type {
  PdfTextObjectInfo,
  ReplaceTextObjectOptions,
  ReplaceTextObjectResult,
} from "./pdfium-content-edit.js";
import type { TileRenderRequest } from "./pdfium-tile.js";
import type { WorkerSuccessResponse } from "./protocol.js";
import * as ops from "./worker-client-ops.js";
import {
  createWorkerAbortError,
  prepareTransferableBytes,
  type WorkerCallOptions,
} from "./worker-client-queue.js";
import { PdfWorkerPool, type PoolWorkerLike, type WorkerPoolStats } from "./worker-pool.js";

export type { PdfWorkerClientOptions } from "./pdf-worker-transport.js";
export class PdfWorkerClient {
  private readonly transport: PdfWorkerTransport;
  private pool: PdfWorkerPool<PoolWorkerLike> | null = null;
  private readonly poolSize: number;
  private docEpoch = 0;
  /** @internal Bound when the document becomes active. */
  onAbort?: () => void;

  constructor(options: PdfWorkerClientOptions = {}) {
    this.transport = new PdfWorkerTransport(options, (failure) => {
      this.pool?.cancelPending(undefined, failure);
      this.onAbort?.();
    });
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
    const session = this.transport.session;
    if (session.failure) return Promise.reject(session.failure);
    return this.getPool().enqueue(
      () => {
        if (session.failure) return Promise.reject(session.failure);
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

  private send(payload: RequestPayload, transfer?: Transferable[]) {
    return this.transport.send(payload, transfer);
  }

  async init(
    wasmBaseUrl: string,
    policy?: TrustedTypesPolicyLike,
    assetIntegrity?: AssetIntegrityMap,
    customFontUrl?: string,
    fontIntegrity?: FontIntegrity,
    fontFetchTimeoutMs?: number,
  ): Promise<string> {
    this.transport.setScriptPolicy(policy);
    const res = await this.send({
      type: "init",
      wasmBaseUrl,
      ...(assetIntegrity && { assetIntegrity }),
      ...(customFontUrl !== undefined && { customFontUrl }),
      ...(fontIntegrity && { fontIntegrity }),
      ...(fontFetchTimeoutMs !== undefined && { fontFetchTimeoutMs }),
    });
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
    options?: WorkerCallOptions & { hideOverlayText?: boolean },
  ): Promise<Uint8ClampedArray<ArrayBuffer>> {
    const epoch = this.docEpoch;
    const hide = options?.hideOverlayText && { hideOverlayText: true };
    const res = await this.enqueueRequest(
      { type: "render", pageIndex, pixelWidth, pixelHeight, rotation, ...hide },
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

  async clearSearchIndex(): Promise<void> {
    const res = await this.send({ type: "clearSearchIndex" });
    if (res.type !== "clearSearchIndex") {
      throw new VellumError("UNKNOWN", "Unexpected worker response for clearSearchIndex.");
    }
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
  listAnnotations(order?: "workspace"): Promise<Annotation[]> {
    return ops.sendListAnnotations((p) => this.send(p), order);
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
  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    return ops.sendSaveDocument((p) => this.send(p), checkedSaveOptions(options));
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

  extractPages(
    pageIndices: number[],
    onWarning?: (warning: string) => void,
    options?: Pick<import("../save-types.js").SaveDocumentOptions, "encryption" | "removeSecurity">,
  ): Promise<Uint8Array> {
    return ops.sendExtractPages((p) => this.send(p), pageIndices, onWarning, options);
  }
  async setRedactionSecurityState(
    removedSecurity: import("../annotation-types.js").RedactionRemovedSecurityInfo | null,
    hadOriginalSignatures?: boolean,
  ): Promise<void> {
    await this.send({ type: "setRedactionSecurityState", removedSecurity, hadOriginalSignatures });
  }
  async setLayerVisibility(hiddenObjNums: number[]): Promise<void> {
    await this.send({ type: "setLayerVisibility", hiddenObjNums });
  }
  applyRedactions(
    regions: RedactionRegion[],
    options?: ApplyRedactionsOptions,
  ): Promise<RedactionResult> {
    return ops.sendApplyRedactions((p) => this.send(p), regions, options);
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

  close(): Promise<void> {
    return this.transport.close();
  }

  dispose(): void {
    this.pool?.cancelPending();
    this.onAbort = undefined;
    this.transport.dispose();
  }
}
