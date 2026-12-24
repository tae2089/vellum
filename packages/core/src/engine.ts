import { DocxDocumentAdapter } from "./adapters/docx/docx-adapter.js";
import { HwpWasmDocumentAdapter } from "./adapters/hwp-adapter.js";
import { ImageDocumentAdapter } from "./adapters/image-adapter.js";
import { OfficeDocumentAdapter } from "./adapters/office-adapter.js";
import { PdfWasmDocumentAdapter } from "./adapters/pdf-wasm-adapter.js";
import type {
  Annotation,
  AnnotationHistoryState,
  RedactionRegion,
  RedactionResult,
} from "./annotation-types.js";
import { resolveDocumentSource } from "./document-loader.js";
import { toVellumError, VellumError } from "./errors.js";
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
  private listeners = new Set<StateListener>();
  private state: ViewerState;

  constructor(options: EngineOptions = {}) {
    this.options = options;
    this.adapters = [
      ...(options.adapters ?? []),
      new PdfWasmDocumentAdapter(),
      new HwpWasmDocumentAdapter(),
      new DocxDocumentAdapter(),
      new OfficeDocumentAdapter(),
      new ImageDocumentAdapter(),
    ];
    this.state = {
      loaded: false,
      loading: false,
      loadProgress: null,
      error: null,
      errorCode: null,
      document: null,
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      crossOriginIsolated: typeof self !== "undefined" ? Boolean(self.crossOriginIsolated) : false,
    };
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

  async load(source: DocumentSource, loadOptions?: LoadDocumentOptions): Promise<DocumentInfo> {
    this.setState({ loading: true, loadProgress: null, error: null, errorCode: null });
    try {
      const resolved = await resolveDocumentSource(source, {
        ...loadOptions,
        onProgress: (progress) => {
          this.setState({ loadProgress: progress });
          loadOptions?.onProgress?.(progress);
        },
      });
      const adapter = this.adapters.find((a) =>
        a.canHandle(resolved.mimeType, resolved.fileName, resolved.bytes),
      );
      if (!adapter) {
        throw new VellumError(
          "UNSUPPORTED_FORMAT",
          `Unsupported document format: "${resolved.fileName}" (${resolved.mimeType || "unknown"})`,
          { details: { fileName: resolved.fileName, mimeType: resolved.mimeType || "unknown" } },
        );
      }

      if (this.activeAdapter && this.activeAdapter !== adapter) {
        this.activeAdapter.dispose();
      }
      this.activeAdapter = adapter;

      const adapterOptions =
        loadOptions?.password !== undefined
          ? { ...this.options, password: loadOptions.password }
          : this.options;
      const docInfo = await adapter.load(resolved, adapterOptions);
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
      this.setState({
        loading: false,
        loaded: false,
        loadProgress: null,
        error: vellumErr.message,
        errorCode: vellumErr.code,
      });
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
    return this.activeAdapter;
  }

  async addAnnotation(annotation: Annotation): Promise<string> {
    const adapter = this.requireAdapter();
    if (!adapter.addAnnotation) {
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    }
    return adapter.addAnnotation(annotation);
  }

  async removeAnnotation(id: string): Promise<boolean> {
    const adapter = this.requireAdapter();
    if (!adapter.removeAnnotation) {
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    }
    return adapter.removeAnnotation(id);
  }

  async updateAnnotation(annotation: Annotation): Promise<boolean> {
    const adapter = this.requireAdapter();
    if (!adapter.updateAnnotation) {
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    }
    return adapter.updateAnnotation(annotation);
  }

  async clearAnnotations(): Promise<boolean> {
    const adapter = this.requireAdapter();
    if (!adapter.clearAnnotations) {
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    }
    return adapter.clearAnnotations();
  }

  async listAnnotations(): Promise<Annotation[]> {
    const adapter = this.requireAdapter();
    return adapter.listAnnotations ? adapter.listAnnotations() : [];
  }

  async undo(): Promise<boolean> {
    const adapter = this.requireAdapter();
    return adapter.undo ? adapter.undo() : false;
  }

  async redo(): Promise<boolean> {
    const adapter = this.requireAdapter();
    return adapter.redo ? adapter.redo() : false;
  }

  async getHistoryState(): Promise<AnnotationHistoryState> {
    const adapter = this.requireAdapter();
    return adapter.getHistoryState ? adapter.getHistoryState() : { canUndo: false, canRedo: false };
  }

  async exportXfdf(): Promise<string> {
    const adapter = this.requireAdapter();
    return adapter.exportXfdf ? adapter.exportXfdf() : "";
  }

  async importXfdf(xfdf: string): Promise<number> {
    const adapter = this.requireAdapter();
    if (!adapter.importXfdf) {
      throw new VellumError("XFDF_IMPORT_FAILED", "Active adapter does not support XFDF import.");
    }
    return adapter.importXfdf(xfdf);
  }

  async exportAnnotationsJson(): Promise<string> {
    const adapter = this.requireAdapter();
    return adapter.exportAnnotationsJson ? adapter.exportAnnotationsJson() : "[]";
  }

  private applyDocumentUpdate(docInfo: DocumentInfo): DocumentInfo {
    this.setState({
      document: docInfo,
      currentPage: Math.min(Math.max(1, this.state.currentPage), Math.max(1, docInfo.pageCount)),
    });
    return docInfo;
  }

  private requirePageOp<K extends keyof DocumentAdapter>(
    key: K,
    label: string,
  ): NonNullable<DocumentAdapter[K]> {
    const fn = this.requireAdapter()[key];
    if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", `Active adapter lacks ${label}.`);
    return fn as NonNullable<DocumentAdapter[K]>;
  }

  async deletePage(pageIndex: number): Promise<DocumentInfo> {
    const fn = this.requirePageOp("deletePage", "page deletion").bind(this.activeAdapter);
    return this.applyDocumentUpdate(await fn(pageIndex));
  }

  async rotatePage(pageIndex: number, deltaDegrees: 90 | 180 | 270 = 90): Promise<DocumentInfo> {
    const fn = this.requirePageOp("rotatePage", "page rotation").bind(this.activeAdapter);
    return this.applyDocumentUpdate(await fn(pageIndex, deltaDegrees));
  }

  async movePage(fromIndex: number, toIndex: number): Promise<DocumentInfo> {
    const fn = this.requirePageOp("movePage", "page reordering").bind(this.activeAdapter);
    return this.applyDocumentUpdate(await fn(fromIndex, toIndex));
  }

  async mergeDocument(source: DocumentSource): Promise<DocumentInfo> {
    const fn = this.requirePageOp("mergeDocument", "PDF merging").bind(this.activeAdapter);
    const resolved = await resolveDocumentSource(source);
    return this.applyDocumentUpdate(await fn(resolved.bytes, resolved.fileName));
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    const adapter = this.requireAdapter();
    if (!adapter.saveDocument)
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter cannot save documents.");
    return adapter.saveDocument(options);
  }

  async verifySignatures(): Promise<PdfSignatureReport> {
    const adapter = this.requireAdapter();
    if (!adapter.verifySignatures)
      return { hasSignatures: false, allValidStructure: false, signatures: [] };
    return adapter.verifySignatures();
  }

  async getFormFields(pageIndex: number): Promise<FormField[]> {
    const adapter = this.requireAdapter();
    if (!adapter.getFormFields) return [];
    return adapter.getFormFields(pageIndex);
  }

  async setFormFieldValue(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
  ): Promise<boolean> {
    const adapter = this.requireAdapter();
    if (!adapter.setFormFieldValue) return false;
    return adapter.setFormFieldValue(pageIndex, annotIndex, value);
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    const adapter = this.requireAdapter();
    if (!adapter.getPageLinks) return [];
    return adapter.getPageLinks(pageIndex);
  }

  async extractPages(pageIndices: number[]): Promise<Uint8Array> {
    const adapter = this.requireAdapter();
    if (!adapter.extractPages)
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter cannot extract pages.");
    return adapter.extractPages(pageIndices);
  }

  async redactSearchMatches(query: string, options?: SearchOptions): Promise<RedactionResult> {
    const result = await this.search(query, options);
    const regions: RedactionRegion[] = [];
    for (const match of result.matches) {
      for (const rect of match.rects) {
        regions.push({
          pageIndex: match.pageIndex,
          rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        });
      }
    }
    return this.applyRedactions(regions);
  }

  async applyRedactions(regions: RedactionRegion[]): Promise<RedactionResult> {
    const adapter = this.requireAdapter();
    if (regions.length === 0) {
      return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
    }
    if (!adapter.applyRedactions) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter does not support redaction.");
    }
    return adapter.applyRedactions(regions);
  }

  setZoom(zoom: number): void {
    const clamped = Math.min(4, Math.max(0.25, Math.round(zoom * 100) / 100));
    if (clamped !== this.state.zoom) {
      this.setState({ zoom: clamped });
    }
  }

  rotateClockwise(): void {
    const next = ((this.state.rotation + 90) % 360) as Rotation;
    this.setState({ rotation: next });
  }

  setCurrentPage(pageNumber: number): void {
    const max = this.state.document?.pageCount ?? 1;
    const clamped = Math.min(max, Math.max(1, Math.floor(pageNumber)));
    if (clamped !== this.state.currentPage) {
      this.setState({ currentPage: clamped });
    }
  }

  dispose(): void {
    if (this.activeAdapter) {
      this.activeAdapter.dispose();
      this.activeAdapter = null;
    }
    this.listeners.clear();
  }
}
