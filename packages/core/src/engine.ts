import { LazyDocumentAdapter } from "./adapters/lazy-adapter.js";
import type {
  Annotation,
  AnnotationHistoryState,
  RedactionRegion,
  RedactionResult,
} from "./annotation-types.js";
import { createDefaultAdapters } from "./default-adapters.js";
import { resolveDocumentSource } from "./document-loader.js";
import * as pdfOps from "./engine-pdf-ops.js";
import {
  collectRedactionRegions,
  createInitialViewerState,
  createUnloadedStatePatch,
  findMatchingAdapter,
} from "./engine-state.js";
import { toVellumError, VellumError } from "./errors.js";
import { type PdfSignOptions, type PdfSignResult, signPdfBytes } from "./pdf-signing.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  DocumentSource,
  EngineOptions,
  FormField,
  LoadDocumentOptions,
  PageLink,
  PageTextContent,
  PdfSignatureReport,
  RenderOptions,
  Rotation,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
  ViewerState,
} from "./types.js";

type StateListener = (state: ViewerState) => void;

export class VellumEngine {
  private readonly options: EngineOptions;
  private readonly adapters: DocumentAdapter[];
  private activeAdapter: DocumentAdapter | null = null;
  private pendingPasswordAdapter: DocumentAdapter | null = null;
  private listeners = new Set<StateListener>();
  private state: ViewerState;
  private loadRequestId = 0;
  private disposed = false;

  constructor(options: EngineOptions = {}) {
    this.options = options;
    this.adapters = [...(options.adapters ?? []), ...createDefaultAdapters()];
    this.state = createInitialViewerState();
  }

  registerAdapter(adapter: DocumentAdapter): void {
    this.adapters.unshift(adapter);
  }

  getState(): ViewerState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<ViewerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private isStaleRequest(reqId: number): boolean {
    return reqId !== this.loadRequestId || this.disposed;
  }

  private activateAdapter(adapter: DocumentAdapter): void {
    if (this.pendingPasswordAdapter && this.pendingPasswordAdapter !== adapter) {
      this.pendingPasswordAdapter.dispose();
    }
    this.pendingPasswordAdapter = null;
    if (this.activeAdapter && this.activeAdapter !== adapter) {
      this.activeAdapter.dispose();
    }
    this.activeAdapter = adapter;
  }

  private handleLoadFailure(err: VellumError): void {
    if (this.activeAdapter) {
      if (err.code === "INVALID_PASSWORD") {
        this.pendingPasswordAdapter = this.activeAdapter;
      } else {
        this.activeAdapter.dispose();
        this.pendingPasswordAdapter = null;
      }
      this.activeAdapter = null;
    }
    this.setState(createUnloadedStatePatch(err.message, err.code));
  }

  async load(source: DocumentSource, loadOptions?: LoadDocumentOptions): Promise<DocumentInfo> {
    if (this.disposed) throw new VellumError("DOCUMENT_OPEN_FAILED", "Engine has been disposed.");
    const reqId = ++this.loadRequestId;
    this.setState({ loading: true, loadProgress: null, error: null, errorCode: null });
    try {
      const resolved = await resolveDocumentSource(source, {
        ...loadOptions,
        onProgress: (progress) => {
          if (this.isStaleRequest(reqId)) return;
          this.setState({ loadProgress: progress });
          loadOptions?.onProgress?.(progress);
        },
      });
      if (this.isStaleRequest(reqId))
        throw new VellumError("DOCUMENT_OPEN_FAILED", "Document load was superseded.");
      const adapter = findMatchingAdapter(this.adapters, resolved);
      this.activateAdapter(adapter);
      const opts =
        loadOptions?.password !== undefined
          ? { ...this.options, password: loadOptions.password }
          : this.options;
      const docInfo = await adapter.load(resolved, opts);
      if (this.isStaleRequest(reqId)) {
        if (this.disposed && this.activeAdapter !== adapter) adapter.dispose();
        return docInfo;
      }
      this.setState({
        loaded: true,
        loading: false,
        loadProgress: null,
        error: null,
        errorCode: null,
        document: docInfo,
        currentPage: 1,
        rotation: 0,
      });
      return docInfo;
    } catch (err) {
      const vellumErr = toVellumError(err);
      if (this.isStaleRequest(reqId)) throw vellumErr;
      this.handleLoadFailure(vellumErr);
      throw vellumErr;
    }
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    overrides?: Partial<RenderOptions>,
  ): Promise<void> {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    await this.activeAdapter.renderPage(pageIndex, canvas, {
      scale: overrides?.scale ?? this.state.zoom,
      rotation: overrides?.rotation ?? this.state.rotation,
      devicePixelRatio: overrides?.devicePixelRatio,
    });
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    const pageInfo = this.state.document?.pages[pageIndex];
    if (!this.activeAdapter.getPageText) {
      return {
        pageIndex,
        pageWidth: pageInfo?.width ?? 0,
        pageHeight: pageInfo?.height ?? 0,
        fullText: "",
        spans: [],
      };
    }
    return this.activeAdapter.getPageText(pageIndex);
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    if (!query.trim()) {
      return { query, matches: [] };
    }
    if (!this.activeAdapter.search) {
      return { query, matches: [] };
    }
    return this.activeAdapter.search(query, options);
  }

  private requireAdapter(): DocumentAdapter {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    return this.activeAdapter instanceof LazyDocumentAdapter
      ? (this.activeAdapter.getLoadedAdapter() ?? this.activeAdapter)
      : this.activeAdapter;
  }

  private requireAnnotOp<K extends keyof DocumentAdapter>(key: K) {
    const adapter = this.requireAdapter();
    const fn = adapter[key];
    if (!fn)
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    return { adapter, fn: fn as NonNullable<DocumentAdapter[K]> };
  }

  async addAnnotation(a: Annotation): Promise<string> {
    const { adapter, fn } = this.requireAnnotOp("addAnnotation");
    return fn.call(adapter, a);
  }
  async removeAnnotation(id: string): Promise<boolean> {
    const { adapter, fn } = this.requireAnnotOp("removeAnnotation");
    return fn.call(adapter, id);
  }
  async updateAnnotation(a: Annotation): Promise<boolean> {
    const { adapter, fn } = this.requireAnnotOp("updateAnnotation");
    return fn.call(adapter, a);
  }
  async clearAnnotations(): Promise<boolean> {
    const { adapter, fn } = this.requireAnnotOp("clearAnnotations");
    return fn.call(adapter);
  }
  async listAnnotations(): Promise<Annotation[]> {
    return this.requireAdapter().listAnnotations?.() ?? [];
  }
  async undo(): Promise<boolean> {
    return this.requireAdapter().undo?.() ?? false;
  }
  async redo(): Promise<boolean> {
    return this.requireAdapter().redo?.() ?? false;
  }
  async getHistoryState(): Promise<AnnotationHistoryState> {
    return this.requireAdapter().getHistoryState?.() ?? { canUndo: false, canRedo: false };
  }
  async exportXfdf(): Promise<string> {
    return this.requireAdapter().exportXfdf?.() ?? "";
  }
  async importXfdf(xfdf: string): Promise<number> {
    const adapter = this.requireAdapter();
    if (!adapter.importXfdf)
      throw new VellumError("XFDF_IMPORT_FAILED", "Active adapter does not support XFDF import.");
    return adapter.importXfdf(xfdf);
  }
  async exportAnnotationsJson(): Promise<string> {
    return this.requireAdapter().exportAnnotationsJson?.() ?? "[]";
  }

  private applyDocumentUpdate(docInfo: DocumentInfo): DocumentInfo {
    this.setState({
      document: docInfo,
      currentPage: Math.min(Math.max(1, this.state.currentPage), Math.max(1, docInfo.pageCount)),
    });
    return docInfo;
  }

  private requirePageOp<K extends keyof DocumentAdapter>(key: K, label: string) {
    const adapter = this.requireAdapter();
    const fn = adapter[key];
    if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", `Active adapter lacks ${label}.`);
    return { adapter, fn: fn as NonNullable<DocumentAdapter[K]> };
  }

  private makeDocGuard(): (msg: string) => void {
    const reqId = this.loadRequestId;
    const raw = this.activeAdapter;
    return (m) =>
      pdfOps.assertEngineDocCurrent(
        () => this.isStaleRequest(reqId),
        () => this.activeAdapter,
        raw,
        m,
      );
  }
  private async guardedPageOp<K extends "deletePage" | "rotatePage" | "movePage">(
    key: K,
    label: string,
    call: (a: DocumentAdapter, fn: NonNullable<DocumentAdapter[K]>) => Promise<DocumentInfo>,
  ): Promise<DocumentInfo> {
    return this.applyDocumentUpdate(
      await pdfOps.runGuardedEnginePageOp(
        this.requireAdapter(),
        key,
        label,
        this.makeDocGuard(),
        call,
      ),
    );
  }
  deletePage(pageIndex: number): Promise<DocumentInfo> {
    return this.guardedPageOp("deletePage", "page deletion", (a, fn) => fn.call(a, pageIndex));
  }
  rotatePage(pageIndex: number, deltaDegrees: 90 | 180 | 270 = 90): Promise<DocumentInfo> {
    return this.guardedPageOp("rotatePage", "page rotation", (a, fn) =>
      fn.call(a, pageIndex, deltaDegrees),
    );
  }
  movePage(fromIndex: number, toIndex: number): Promise<DocumentInfo> {
    return this.guardedPageOp("movePage", "page reordering", (a, fn) =>
      fn.call(a, fromIndex, toIndex),
    );
  }
  async mergeDocument(source: DocumentSource): Promise<DocumentInfo> {
    const guard = this.makeDocGuard();
    return this.applyDocumentUpdate(
      await pdfOps.runGuardedMergeDocument(
        this.requireAdapter(),
        () => resolveDocumentSource(source),
        guard,
      ),
    );
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    const { adapter, fn } = this.requirePageOp("saveDocument", "document saving");
    return fn.call(adapter, options);
  }
  async signDocument(options: PdfSignOptions): Promise<PdfSignResult> {
    return signPdfBytes(await this.saveDocument(), options);
  }
  async verifySignatures(): Promise<PdfSignatureReport> {
    const adapter = this.requireAdapter();
    return adapter.verifySignatures
      ? adapter.verifySignatures()
      : { hasSignatures: false, allValidStructure: false, signatures: [] };
  }
  validateCompliance() {
    return pdfOps.runEngineValidateCompliance(this.requireAdapter());
  }
  optimizeDocument(options?: import("./types.js").PdfOptimizeOptions) {
    return pdfOps.runEngineOptimizeDocument(this.requireAdapter(), options);
  }
  convertToPdfA2b(options?: import("./pdfa-converter.js").PdfAConvertOptions) {
    return pdfOps.runEngineConvertToPdfA2b(this.requireAdapter(), options);
  }
  async getFormFields(pageIndex: number): Promise<FormField[]> {
    return this.requireAdapter().getFormFields?.(pageIndex) ?? [];
  }
  async setFormFieldValue(p: number, a: number, v: string | boolean): Promise<boolean> {
    return this.requireAdapter().setFormFieldValue?.(p, a, v) ?? false;
  }
  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    return this.requireAdapter().getPageLinks?.(pageIndex) ?? [];
  }
  async extractPages(pageIndices: number[]): Promise<Uint8Array> {
    const { adapter, fn } = this.requirePageOp("extractPages", "page extraction");
    return fn.call(adapter, pageIndices);
  }
  async setLayerVisibility(hiddenObjNums: number[]): Promise<void> {
    await this.requireAdapter().setLayerVisibility?.(hiddenObjNums);
  }
  redactSearchMatches(query: string, options?: SearchOptions): Promise<RedactionResult> {
    return pdfOps.runGuardedRedactMatches(
      this.requireAdapter(),
      () => this.search(query, options),
      this.makeDocGuard(),
      collectRedactionRegions,
    );
  }
  async applyRedactions(regions: RedactionRegion[]): Promise<RedactionResult> {
    if (regions.length === 0) return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
    const { adapter, fn } = this.requirePageOp("applyRedactions", "redaction");
    return fn.call(adapter, regions);
  }

  setZoom(zoom: number): void {
    const clamped = Math.min(4, Math.max(0.25, Math.round(zoom * 100) / 100));
    if (clamped !== this.state.zoom) this.setState({ zoom: clamped });
  }
  rotateClockwise(): void {
    this.setState({ rotation: ((this.state.rotation + 90) % 360) as Rotation });
  }
  setCurrentPage(pageNumber: number): void {
    const max = this.state.document?.pageCount ?? 1;
    const clamped = Math.min(max, Math.max(1, Math.floor(pageNumber)));
    if (clamped !== this.state.currentPage) this.setState({ currentPage: clamped });
  }
  /** Closes the active document and resets viewer state so stale calls throw `DOCUMENT_NOT_LOADED` (#421). */
  clear(): void {
    this.loadRequestId += 1;
    const pending = this.pendingPasswordAdapter;
    this.pendingPasswordAdapter = null;
    if (pending && pending !== this.activeAdapter) pending.dispose();
    this.activeAdapter?.dispose();
    this.activeAdapter = null;
    this.setState(createUnloadedStatePatch());
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
    this.listeners.clear();
  }
}
