import type { Annotation, AnnotationHistoryState } from "../annotation-types.js";
import type { PdfComplianceReport } from "../compliance.js";
import { VellumError } from "../errors.js";
import type { PdfAConvertOptions } from "../pdfa-converter.js";
import { importBundled, type TrustedTypesPolicyLike } from "../trusted-scripts.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  FormField,
  LoadedDocumentSource,
  PageLink,
  PageTextContent,
  PdfOptimizeOptions,
  PdfOptimizeResult,
  PdfSignatureReport,
  RenderOptions,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
} from "../types.js";
import type { WorkerPdfAConvertResult } from "../worker/worker-client-ops.js";
import { AdapterLoad, withLoadGuard } from "./adapter-load.js";

export interface LazyDocumentAdapterConfig {
  readonly id: string;
  readonly supportsRandomAccess?: boolean;
  match(mimeType: string, fileName: string, bytes: Uint8Array): boolean;
  loadAdapter(policy?: TrustedTypesPolicyLike): Promise<DocumentAdapter>;
}

/**
 * Defers importing and instantiating heavy format-specific adapters (HWP, DOCX, XLSX,
 * PPTX, TIFF, Email) until `load()` is actually invoked for a matching document.
 */
export class LazyDocumentAdapter implements DocumentAdapter {
  readonly id: string;
  readonly supportsRandomAccess?: boolean;
  private readonly matchFn: LazyDocumentAdapterConfig["match"];
  private readonly loadAdapterFn: LazyDocumentAdapterConfig["loadAdapter"];
  private instance: DocumentAdapter | null = null;
  private pendingLoad: Promise<DocumentAdapter> | null = null;
  private loadEpoch = 0;
  private policy?: TrustedTypesPolicyLike;
  private readonly requests = new AdapterLoad();

  constructor(config: LazyDocumentAdapterConfig) {
    this.id = config.id;
    this.supportsRandomAccess = config.supportsRandomAccess;
    this.matchFn = config.match;
    this.loadAdapterFn = config.loadAdapter;
  }

  getLoadedAdapter(): DocumentAdapter | null {
    return this.instance;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    return this.matchFn(mimeType, fileName, bytes);
  }

  private async ensureAdapter(policy?: TrustedTypesPolicyLike): Promise<DocumentAdapter> {
    if (this.instance) return this.instance;
    const epoch = this.loadEpoch;
    if (!this.pendingLoad) {
      this.pendingLoad = this.loadAdapterFn(policy)
        .then((adapter) => {
          if (epoch !== this.loadEpoch) {
            adapter.dispose();
            throw new VellumError(
              "DOCUMENT_OPEN_FAILED",
              `Lazy adapter "${this.id}" was disposed while loading.`,
            );
          }
          this.instance = adapter;
          return adapter;
        })
        .catch((err) => {
          if (epoch === this.loadEpoch) this.pendingLoad = null;
          throw err;
        });
    }
    return this.pendingLoad;
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.requests.begin(options);
    const policy = options.trustedTypesPolicy;
    const adapter = this.instance ?? (await this.ensureAdapter(policy));
    check();
    const info = await withLoadGuard(options, check, (guarded) => adapter.load(source, guarded));
    check();
    this.policy = policy;
    return info;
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

  async clearSearchIndex(): Promise<void> {
    await this.instance?.clearSearchIndex?.();
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    const adapter = this.instance;
    if (!adapter?.getPageLinks) return [];
    return adapter.getPageLinks(pageIndex);
  }

  async listAnnotations(order?: "workspace"): Promise<Annotation[]> {
    const adapter = this.instance;
    if (!adapter?.listAnnotations) return [];
    return adapter.listAnnotations(order);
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

  async getFormFields(pageIndex: number): Promise<FormField[]> {
    return this.instance?.getFormFields ? this.instance.getFormFields(pageIndex) : [];
  }

  async setFormFieldValue(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
  ): Promise<boolean> {
    return this.instance?.setFormFieldValue
      ? this.instance.setFormFieldValue(pageIndex, annotIndex, value)
      : false;
  }

  async verifySignatures(
    options?: import("../types.js").SignatureVerifyOptions,
  ): Promise<PdfSignatureReport> {
    return this.instance?.verifySignatures
      ? this.instance.verifySignatures(options)
      : { hasSignatures: false, allValidStructure: false, signatures: [] };
  }

  async setLayerVisibility(hiddenObjNums: number[]): Promise<void> {
    if (this.instance?.setLayerVisibility) {
      await this.instance.setLayerVisibility(hiddenObjNums);
    }
  }

  async validateCompliance(): Promise<PdfComplianceReport> {
    if (this.instance?.validateCompliance) return this.instance.validateCompliance();
    const { validatePdfCompliance } = await importBundled(
      this.policy,
      import.meta.url,
      "../compliance.js",
      () => import("../compliance.js"),
    );
    return validatePdfCompliance(await this.saveDocument());
  }

  async optimizeDocument(options?: PdfOptimizeOptions): Promise<PdfOptimizeResult> {
    if (this.instance?.optimizeDocument) return this.instance.optimizeDocument(options);
    const { optimizePdfBytes } = await importBundled(
      this.policy,
      import.meta.url,
      "../pdf-optimizer.js",
      () => import("../pdf-optimizer.js"),
    );
    return optimizePdfBytes(await this.saveDocument(), options);
  }

  async convertToPdfA2b(options?: PdfAConvertOptions): Promise<WorkerPdfAConvertResult> {
    if (this.instance?.convertToPdfA2b) return this.instance.convertToPdfA2b(options);
    const { convertToPdfA2b } = await importBundled(
      this.policy,
      import.meta.url,
      "../pdfa-converter.js",
      () => import("../pdfa-converter.js"),
    );
    return convertToPdfA2b(await this.saveDocument(), options);
  }

  dispose(): void {
    this.requests.invalidate();
    this.loadEpoch += 1;
    this.pendingLoad = null;
    this.policy = undefined;
    const inst = this.instance;
    this.instance = null;
    inst?.dispose();
  }
}
