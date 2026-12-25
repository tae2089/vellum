import type {
  Annotation,
  AnnotationHistoryState,
  RedactionRegion,
  RedactionResult,
} from "../annotation-types.js";
import { VellumError } from "../errors.js";
import {
  computeVisibleTiles,
  shouldUseTiledRendering,
  TileLruCache,
  type TileScheduleOptions,
  type ViewportBounds,
} from "../tile-scheduler.js";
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
import { clampRenderDimensions } from "../worker/render-limits.js";
import { PdfWorkerClient } from "../worker/worker-client.js";

function resolveWasmBaseUrl(assetsPath: string): string {
  const base = assetsPath.replace(/\/+$/, "");
  const origin = typeof location !== "undefined" ? location.href : "http://localhost/";
  return new URL(`${base}/wasm`, origin).href;
}

export class PdfWasmDocumentAdapter implements DocumentAdapter {
  readonly id = "pdf-wasm";
  private readonly workerClient = new PdfWorkerClient();
  private readonly tileCache = new TileLruCache<Uint8ClampedArray<ArrayBuffer>>(64);
  private pages: PageInfo[] = [];
  private loaded = false;

  get tileCacheSize(): number {
    return this.tileCache.size;
  }

  clearTileCache(): void {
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
    this.ensureLoaded();
    if (!shouldUseTiledRendering(options.scale, options.minZoomForTiling)) {
      await this.renderPage(pageIndex, canvas, options);
      return 0;
    }
    const pageInfo = this.pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const rawDpr =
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
    // Cap backing-store dimensions and total pixels (16MP / 8192px) to prevent OOM at extreme zoom (#601).
    const maxScale = Math.min(
      8192 / cssWidth,
      8192 / cssHeight,
      Math.sqrt(16_777_216 / (cssWidth * cssHeight)),
    );
    const dpr = Math.max(0.25, Math.min(rawDpr, maxScale));
    const fullWidth = Math.max(1, Math.round(cssWidth * dpr));
    const fullHeight = Math.max(1, Math.round(cssHeight * dpr));

    if (canvas.width !== fullWidth || canvas.height !== fullHeight) {
      canvas.width = fullWidth;
      canvas.height = fullHeight;
    }
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    const scaledViewport: ViewportBounds = {
      scrollLeft: viewport.scrollLeft * dpr,
      scrollTop: viewport.scrollTop * dpr,
      width: viewport.width * dpr,
      height: viewport.height * dpr,
    };
    const tiles = computeVisibleTiles(
      pageIndex,
      fullWidth,
      fullHeight,
      scaledViewport,
      options.scale,
      { ...options, rotation },
    );
    const ctx = canvas.getContext("2d");
    for (const tile of tiles) {
      let pixels = this.tileCache.get(tile.key);
      if (!pixels) {
        const rendered = await this.workerClient.renderTile({
          pageIndex,
          fullWidth,
          fullHeight,
          tileX: tile.x,
          tileY: tile.y,
          tileWidth: tile.width,
          tileHeight: tile.height,
          rotation,
        });
        pixels = rendered.pixels;
        this.tileCache.set(tile.key, pixels);
      }
      if (ctx) {
        ctx.putImageData(new ImageData(pixels, tile.width, tile.height), tile.x, tile.y);
      }
    }
    return tiles.length;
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
    if (typeof self !== "undefined" && !self.crossOriginIsolated) {
      throw new VellumError(
        "COOP_COEP_MISSING",
        "Vellum PDF WASM engine requires SharedArrayBuffer (crossOriginIsolated=true). " +
          "Serve the page with Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.",
      );
    }

    const assetsPath = options.assetsPath ?? "/vellum-assets";
    const wasmBaseUrl = resolveWasmBaseUrl(assetsPath);

    await this.workerClient.init(wasmBaseUrl);
    const docInfo = await this.workerClient.open(source.bytes, source.fileName, options.password);
    this.pages = docInfo.pages;
    this.loaded = true;
    return docInfo;
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.loaded) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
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

    const pixels = await this.workerClient.render(pageIndex, pixelWidth, pixelHeight, rotation);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.putImageData(new ImageData(pixels, pixelWidth, pixelHeight), 0, 0);
    }
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    if (!this.loaded) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
    return this.workerClient.getPageText(pageIndex);
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    if (!this.loaded) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
    return this.workerClient.search(query, options);
  }

  async addAnnotation(annotation: Annotation): Promise<string> {
    this.ensureLoaded();
    return this.workerClient.addAnnotation(annotation);
  }

  async removeAnnotation(id: string): Promise<boolean> {
    this.ensureLoaded();
    return this.workerClient.removeAnnotation(id);
  }

  async updateAnnotation(annotation: Annotation): Promise<boolean> {
    this.ensureLoaded();
    return this.workerClient.updateAnnotation(annotation);
  }

  async clearAnnotations(): Promise<boolean> {
    this.ensureLoaded();
    return this.workerClient.clearAnnotations();
  }

  async listAnnotations(): Promise<Annotation[]> {
    this.ensureLoaded();
    return this.workerClient.listAnnotations();
  }

  async undo(): Promise<boolean> {
    this.ensureLoaded();
    return this.workerClient.undo();
  }

  async redo(): Promise<boolean> {
    this.ensureLoaded();
    return this.workerClient.redo();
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
    this.ensureLoaded();
    return this.workerClient.importXfdf(xfdf, options);
  }

  async exportAnnotationsJson(): Promise<string> {
    this.ensureLoaded();
    return this.workerClient.exportAnnotationsJson();
  }

  async deletePage(pageIndex: number): Promise<DocumentInfo> {
    this.ensureLoaded();
    const docInfo = await this.workerClient.deletePage(pageIndex);
    this.pages = docInfo.pages;
    this.clearTileCache();
    return docInfo;
  }

  async rotatePage(pageIndex: number, deltaDegrees: 90 | 180 | 270): Promise<DocumentInfo> {
    this.ensureLoaded();
    const docInfo = await this.workerClient.rotatePage(pageIndex, deltaDegrees);
    this.pages = docInfo.pages;
    this.clearTileCache();
    return docInfo;
  }

  async movePage(fromIndex: number, toIndex: number): Promise<DocumentInfo> {
    this.ensureLoaded();
    const docInfo = await this.workerClient.movePage(fromIndex, toIndex);
    this.pages = docInfo.pages;
    this.clearTileCache();
    return docInfo;
  }

  async mergeDocument(bytes: Uint8Array, fileName?: string): Promise<DocumentInfo> {
    this.ensureLoaded();
    const docInfo = await this.workerClient.mergeDocument(bytes, fileName);
    this.pages = docInfo.pages;
    this.clearTileCache();
    return docInfo;
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    this.ensureLoaded();
    return this.workerClient.saveDocument(options);
  }

  async getFormFields(pageIndex: number): Promise<FormField[]> {
    this.ensureLoaded();
    return this.workerClient.getFormFields(pageIndex);
  }

  async setFormFieldValue(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
  ): Promise<boolean> {
    this.ensureLoaded();
    const ok = await this.workerClient.setFormFieldValue(pageIndex, annotIndex, value);
    if (ok) this.clearTileCache();
    return ok;
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    this.ensureLoaded();
    return this.workerClient.getPageLinks(pageIndex);
  }

  async extractPages(pageIndices: number[]): Promise<Uint8Array> {
    this.ensureLoaded();
    return this.workerClient.extractPages(pageIndices);
  }

  async setLayerVisibility(hiddenObjNums: number[]): Promise<void> {
    this.ensureLoaded();
    await this.workerClient.setLayerVisibility(hiddenObjNums);
    this.clearTileCache();
  }

  async applyRedactions(regions: RedactionRegion[]): Promise<RedactionResult> {
    this.ensureLoaded();
    const result = await this.workerClient.applyRedactions(regions);
    this.clearTileCache();
    return result;
  }

  async verifySignatures(
    options?: Parameters<PdfWorkerClient["verifySignatures"]>[0],
  ): Promise<PdfSignatureReport> {
    this.ensureLoaded();
    return this.workerClient.verifySignatures(options);
  }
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
    this.clearTileCache();
    this.workerClient.dispose();
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
  }
}
