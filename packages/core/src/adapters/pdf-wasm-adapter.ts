import type {
  Annotation,
  AnnotationHistoryState,
  ApplyRedactionsOptions,
  RedactionRegion,
} from "../annotation-types.js";
import { runDocumentEdit } from "../document-edit.js";
import { VellumError } from "../errors.js";
import { TileLruCache, type TileScheduleOptions, type ViewportBounds } from "../tile-scheduler.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  FormField,
  ImportXfdfOptions,
  LoadedDocumentSource,
  PageInfo,
  PageLink,
  PageTextContent,
  PdfSignatureReport,
  RenderOptions,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
} from "../types.js";
import { resolveSafeWasmBaseUrl } from "../url-policy.js";
import { keepWarnings } from "../worker/document-edit-warnings.js";
import { clampRenderDimensions } from "../worker/render-limits.js";
import { PdfWorkerClient } from "../worker/worker-client.js";
import { workerAbortHandler } from "./adapter-load.js";
import {
  loadPdfWasmFromSource,
  type ProgressiveAdapterLoadOptions,
  renderPdfWasmPageTiles,
  runPdfWasmProgressiveLoad,
} from "./pdf-wasm-tiles.js";
import { WorkerDocumentLoad } from "./worker-document-load.js";

type PdfEdit<T> = (worker: PdfWorkerClient) => Promise<T>;

export class PdfWasmDocumentAdapter implements DocumentAdapter {
  readonly id = "pdf-wasm";
  readonly supportsRandomAccess = true;
  private readonly requests = new WorkerDocumentLoad(() => new PdfWorkerClient());
  private workerClient = new PdfWorkerClient();
  private readonly tileCache = new TileLruCache<Uint8ClampedArray<ArrayBuffer>>(64);
  private pages: PageInfo[] = [];
  private loaded = false;
  private info?: DocumentInfo;
  private docGeneration = 0;
  private activeLoad: Promise<DocumentInfo> | null = null;

  get tileCacheSize(): number {
    return this.tileCache.size;
  }

  clearTileCache(): void {
    this.tileCache.clear();
  }

  private invalidateTiles(): void {
    this.docGeneration += 1;
    this.tileCache.clear();
  }

  /**
   * Renders only visible viewport tiles via PDFium clip rendering when `scale >= minZoomForTiling`.
   * Falls back to full `renderPage()` at lower zoom levels.
   */
  async renderPageTiles(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    viewport: ViewportBounds,
    options: RenderOptions & TileScheduleOptions,
  ): Promise<number> {
    if (this.activeLoad) await this.activeLoad.catch(() => undefined);
    this.ensureLoaded();
    const gen = this.docGeneration;
    return renderPdfWasmPageTiles(
      this.pages,
      this.workerClient,
      this.tileCache,
      (idx, c, opts) => this.renderPage(idx, c, opts),
      pageIndex,
      canvas,
      viewport,
      options,
      () => this.docGeneration === gen,
    );
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    if (mimeType.toLowerCase().includes("pdf") || fileName.toLowerCase().endsWith(".pdf")) {
      return true;
    }
    // "%PDF-" header check
    return (
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    return this.open(options, async (worker, check) => {
      if (
        options.requireCrossOriginIsolated &&
        typeof self !== "undefined" &&
        !self.crossOriginIsolated
      ) {
        throw new VellumError(
          "COOP_COEP_MISSING",
          "Vellum PDF WASM engine requires SharedArrayBuffer (crossOriginIsolated=true). " +
            "Serve the page with Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.",
        );
      }
      return loadPdfWasmFromSource(
        worker,
        source,
        options,
        (p) => resolveSafeWasmBaseUrl(p, options.allowedAssetOrigins),
        check,
      );
    });
  }

  async loadProgressive(
    url: string,
    options: ProgressiveAdapterLoadOptions,
  ): Promise<DocumentInfo> {
    return this.open(options, (worker, check) =>
      runPdfWasmProgressiveLoad(
        worker,
        url,
        options,
        (p) => resolveSafeWasmBaseUrl(p, options.allowedAssetOrigins),
        check,
      ),
    );
  }

  private async open(
    options: EngineOptions,
    read: (worker: PdfWorkerClient, check: () => void) => Promise<DocumentInfo>,
  ) {
    const task = this.requests.open(options, this.workerClient, read, (worker, info) => {
      worker.onAbort = workerAbortHandler(options);
      this.workerClient = worker;
      this.invalidateTiles();
      this.pages = info.pages;
      this.info = info;
      this.loaded = true;
    });
    this.activeLoad = task;
    try {
      return await task;
    } finally {
      if (this.activeLoad === task) this.activeLoad = null;
    }
  }
  getProgressiveStats() {
    return this.workerClient.getProgressiveStats();
  }
  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (this.activeLoad) await this.activeLoad.catch(() => undefined);
    this.ensureLoaded();
    const gen = this.docGeneration;
    const pageInfo = this.pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }

    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = options.rotation ?? 0;
    const swapped = rotation === 90 || rotation === 270;

    const cssWidth = Math.max(
      1,
      Math.round((swapped ? pageInfo.height : pageInfo.width) * options.scale),
    );
    const cssHeight = Math.max(
      1,
      Math.round((swapped ? pageInfo.width : pageInfo.height) * options.scale),
    );
    const rawPixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const rawPixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    const { width: pixelWidth, height: pixelHeight } = clampRenderDimensions(
      rawPixelWidth,
      rawPixelHeight,
    );

    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;

    const pixels = await this.workerClient.render(pageIndex, pixelWidth, pixelHeight, rotation, {
      priority: options.priority,
      signal: options.signal,
      tag: `render:${pageIndex}`,
      hideOverlayText: options.hideOverlayText,
    });
    if (options.signal?.aborted || this.docGeneration !== gen) return;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.putImageData(new ImageData(pixels, pixelWidth, pixelHeight), 0, 0);
    }
  }

  async getPageText(
    pageIndex: number,
    options?: { signal?: AbortSignal },
  ): Promise<PageTextContent> {
    this.ensureLoaded();
    return this.workerClient.getPageText(pageIndex, {
      priority: "normal",
      signal: options?.signal,
      tag: `text:${pageIndex}`,
    });
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    this.ensureLoaded();
    return this.workerClient.search(query, options);
  }
  async clearSearchIndex(): Promise<void> {
    this.ensureLoaded();
    return this.workerClient.clearSearchIndex();
  }

  private async edit<T>(run: PdfEdit<T>, publish?: (result: T) => void) {
    this.ensureLoaded();
    const generation = this.requests.generation;
    return runDocumentEdit(
      () => generation === this.requests.generation,
      async (current) => {
        const result = await run(this.workerClient);
        if (current()) publish?.(result);
        return result;
      },
    );
  }

  async addAnnotation(annotation: Annotation): Promise<string> {
    return this.edit((worker) => worker.addAnnotation(annotation));
  }
  async removeAnnotation(id: string): Promise<boolean> {
    return this.edit((worker) => worker.removeAnnotation(id));
  }
  async updateAnnotation(annotation: Annotation): Promise<boolean> {
    return this.edit((worker) => worker.updateAnnotation(annotation));
  }
  async clearAnnotations(): Promise<boolean> {
    return this.edit((worker) => worker.clearAnnotations());
  }
  async listAnnotations(order?: "workspace"): Promise<Annotation[]> {
    this.ensureLoaded();
    return this.workerClient.listAnnotations(order);
  }
  async undo(): Promise<boolean> {
    return this.edit((worker) => worker.undo());
  }
  async redo(): Promise<boolean> {
    return this.edit((worker) => worker.redo());
  }
  async getHistoryState(): Promise<AnnotationHistoryState> {
    this.ensureLoaded();
    return this.workerClient.getHistoryState();
  }
  async exportXfdf(): Promise<string> {
    this.ensureLoaded();
    return this.workerClient.exportXfdf();
  }
  async importXfdf(xfdf: string, options?: ImportXfdfOptions): Promise<number> {
    return this.edit((worker) => worker.importXfdf(xfdf, options));
  }
  async exportAnnotationsJson(): Promise<string> {
    this.ensureLoaded();
    return this.workerClient.exportAnnotationsJson();
  }

  private editPages(edit: PdfEdit<DocumentInfo>) {
    return this.edit(edit, (docInfo) => {
      this.pages = docInfo.pages;
      this.invalidateTiles();
    });
  }

  deletePage = (pageIndex: number) => this.editPages((worker) => worker.deletePage(pageIndex));
  rotatePage = (pageIndex: number, deltaDegrees: 90 | 180 | 270) =>
    this.editPages((worker) => worker.rotatePage(pageIndex, deltaDegrees));
  movePage = (fromIndex: number, toIndex: number) =>
    this.editPages((worker) => worker.movePage(fromIndex, toIndex));
  mergeDocument = (bytes: Uint8Array, fileName?: string) =>
    this.editPages((worker) => worker.mergeDocument(bytes, fileName));
  saveDocument = (options?: SaveDocumentOptions): Promise<Uint8Array> =>
    this.edit((worker) => worker.saveDocument(options));

  async getFormFields(pageIndex: number, options?: { signal?: AbortSignal }): Promise<FormField[]> {
    this.ensureLoaded();
    return this.workerClient.getFormFields(pageIndex, {
      priority: "normal",
      signal: options?.signal,
      tag: `form:${pageIndex}`,
    });
  }

  async setFormFieldValue(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
  ): Promise<boolean> {
    return this.edit(
      (worker) => worker.setFormFieldValue(pageIndex, annotIndex, value),
      (ok) => {
        if (ok) this.invalidateTiles();
      },
    );
  }

  getPageLinks = (pageIndex: number, options?: { signal?: AbortSignal }): Promise<PageLink[]> => {
    this.ensureLoaded();
    return this.workerClient.getPageLinks(pageIndex, {
      priority: "normal",
      signal: options?.signal,
      tag: `link:${pageIndex}`,
    });
  };
  extractPages = (
    pageIndices: number[],
    onWarning?: (w: string) => void,
    options?: Pick<SaveDocumentOptions, "encryption" | "removeSecurity">,
  ) => {
    this.ensureLoaded();
    return this.workerClient.extractPages(pageIndices, onWarning, options);
  };
  setRedactionSecurityState = (
    info: import("../annotation-types.js").RedactionRemovedSecurityInfo | null,
    hadSigs?: boolean,
  ) => {
    this.ensureLoaded();
    return this.workerClient.setRedactionSecurityState(info, hadSigs);
  };
  setLayerVisibility = (hidden: number[]) =>
    this.edit(
      (worker) => worker.setLayerVisibility(hidden),
      () => this.invalidateTiles(),
    );
  applyRedactions = (regions: RedactionRegion[], opts?: ApplyRedactionsOptions) =>
    this.edit(
      (worker) => worker.applyRedactions(regions, opts),
      (result) => {
        this.invalidateTiles();
        keepWarnings(this.info, result.warnings);
      },
    );

  verifySignatures = (
    options?: Parameters<PdfWorkerClient["verifySignatures"]>[0],
  ): Promise<PdfSignatureReport> => {
    this.ensureLoaded();
    return this.workerClient.verifySignatures(options);
  };
  validateCompliance() {
    this.ensureLoaded();
    return this.workerClient.validateCompliance();
  }
  optimizeDocument(options?: Parameters<PdfWorkerClient["optimizeDocument"]>[0]) {
    this.ensureLoaded();
    return this.workerClient.optimizeDocument(options);
  }
  convertToPdfA2b(options?: Parameters<PdfWorkerClient["convertToPdfA2b"]>[0]) {
    this.ensureLoaded();
    return this.workerClient.convertToPdfA2b(options);
  }
  dispose(): void {
    this.loaded = false;
    this.pages = [];
    this.invalidateTiles();
    this.activeLoad = null;
    this.requests.dispose(this.workerClient);
  }
  private ensureLoaded(): void {
    if (!this.loaded) throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
  }
}
