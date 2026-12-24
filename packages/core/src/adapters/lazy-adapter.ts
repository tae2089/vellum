import type { Annotation, AnnotationHistoryState } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageLink,
  PageTextContent,
  RenderOptions,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
} from "../types.js";

export interface LazyDocumentAdapterConfig {
  readonly id: string;
  match(mimeType: string, fileName: string, bytes: Uint8Array): boolean;
  loadAdapter(): Promise<DocumentAdapter>;
}

/**
 * Defers importing and instantiating heavy format-specific adapters (HWP, DOCX, XLSX,
 * PPTX, TIFF, Email) until `load()` is actually invoked for a matching document.
 */
export class LazyDocumentAdapter implements DocumentAdapter {
  readonly id: string;
  private readonly matchFn: LazyDocumentAdapterConfig["match"];
  private readonly loadAdapterFn: LazyDocumentAdapterConfig["loadAdapter"];
  private instance: DocumentAdapter | null = null;
  private pendingLoad: Promise<DocumentAdapter> | null = null;

  constructor(config: LazyDocumentAdapterConfig) {
    this.id = config.id;
    this.matchFn = config.match;
    this.loadAdapterFn = config.loadAdapter;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    return this.matchFn(mimeType, fileName, bytes);
  }

  private async ensureAdapter(): Promise<DocumentAdapter> {
    if (this.instance) return this.instance;
    if (!this.pendingLoad) {
      this.pendingLoad = this.loadAdapterFn().then((adapter) => {
        this.instance = adapter;
        return adapter;
      });
    }
    return this.pendingLoad;
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const adapter = await this.ensureAdapter();
    return adapter.load(source, options);
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const adapter = this.instance;
    if (!adapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", `Lazy adapter "${this.id}" is not loaded.`);
    }
    return adapter.renderPage(pageIndex, canvas, options);
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const adapter = this.instance;
    if (!adapter?.getPageText) {
      return { pageIndex, pageWidth: 0, pageHeight: 0, fullText: "", spans: [] };
    }
    return adapter.getPageText(pageIndex);
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const adapter = this.instance;
    if (!adapter?.search) {
      return { query, matches: [] };
    }
    return adapter.search(query, options);
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    const adapter = this.instance;
    if (!adapter?.getPageLinks) return [];
    return adapter.getPageLinks(pageIndex);
  }

  async listAnnotations(): Promise<Annotation[]> {
    const adapter = this.instance;
    if (!adapter?.listAnnotations) return [];
    return adapter.listAnnotations();
  }

  async addAnnotation(annotation: Annotation): Promise<string> {
    if (!this.instance?.addAnnotation) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter cannot add annotations.");
    }
    return this.instance.addAnnotation(annotation);
  }

  async removeAnnotation(id: string): Promise<boolean> {
    if (!this.instance?.removeAnnotation) return false;
    return this.instance.removeAnnotation(id);
  }

  async updateAnnotation(annotation: Annotation): Promise<boolean> {
    if (!this.instance?.updateAnnotation) return false;
    return this.instance.updateAnnotation(annotation);
  }

  async clearAnnotations(): Promise<boolean> {
    if (!this.instance?.clearAnnotations) return false;
    return this.instance.clearAnnotations();
  }

  async undo(): Promise<boolean> {
    if (!this.instance?.undo) return false;
    return this.instance.undo();
  }

  async redo(): Promise<boolean> {
    if (!this.instance?.redo) return false;
    return this.instance.redo();
  }

  async getHistoryState(): Promise<AnnotationHistoryState> {
    if (!this.instance?.getHistoryState) return { canUndo: false, canRedo: false };
    return this.instance.getHistoryState();
  }

  async exportXfdf(): Promise<string> {
    if (!this.instance?.exportXfdf) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter cannot export XFDF.");
    }
    return this.instance.exportXfdf();
  }

  async importXfdf(xfdf: string): Promise<number> {
    if (!this.instance?.importXfdf) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter cannot import XFDF.");
    }
    return this.instance.importXfdf(xfdf);
  }

  async exportAnnotationsJson(): Promise<string> {
    if (!this.instance?.exportAnnotationsJson) return "[]";
    return this.instance.exportAnnotationsJson();
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    if (!this.instance?.saveDocument) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Active adapter cannot save documents.");
    }
    return this.instance.saveDocument(options);
  }

  dispose(): void {
    this.instance?.dispose();
  }
}
