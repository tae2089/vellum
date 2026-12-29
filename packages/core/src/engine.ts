import { checkRequest, EngineLoads, finishLoad } from "./adapters/adapter-load.js";
import { LazyDocumentAdapter } from "./adapters/lazy-adapter.js";
import type {
  Annotation,
  AnnotationHistoryState,
  ApplyRedactionsOptions,
  RedactionRegion,
} from "./annotation-types.js";
import { createDefaultAdapters } from "./default-adapters.js";
import { resolveDocumentSource } from "./document-loader.js";
import { EngineEdits } from "./engine-edits.js";
import * as pdfOps from "./engine-pdf-ops.js";
import {
  renderEnginePageTiles as renderEnginePage,
  resolveDocumentSourceWithProgressive,
  tryLoadProgressiveViaAdapter,
} from "./engine-progressive.js";
import {
  collectRedactionRegions,
  createInitialViewerState,
  createUnloadedStatePatch,
  findMatchingAdapter,
  loadedState,
  snapshotEngineLoad,
} from "./engine-state.js";
import { exportEngineXfdf } from "./engine-xfdf.js";
import { toVellumError, VellumError } from "./errors.js";
import { checkLocalSource } from "./local-file-chunk-reader.js";
import type { PdfSignOptions, PdfSignResult } from "./pdf-signing.js";
import { validateRegexPattern } from "./regex-limits.js";
import { assertSaveEncryptionSupported, checkedSaveOptions } from "./save-options.js";
import {
  EngineSignatureContext,
  type SignatureEngineOptions,
  type SignaturePolicyOptions,
} from "./signature-verify-policy.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  DocumentSource,
  ImportXfdfOptions,
  LoadDocumentOptions,
  RenderOptions,
  Rotation,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
  ViewerState,
} from "./types.js";

type StateListener = (state: ViewerState) => void;

export class VellumEngine {
  private readonly options: SignatureEngineOptions;
  private readonly adapters: DocumentAdapter[];
  private activeAdapter: DocumentAdapter | null = null;
  private readonly sigCtx = new EngineSignatureContext();
  private pendingPasswordAdapter: DocumentAdapter | null = null;
  private listeners = new Set<StateListener>();
  private state: ViewerState;
  private readonly loads = new EngineLoads();
  private disposed = false;
  private readonly edits = new EngineEdits((e) =>
    this.setState({ error: e.message, errorCode: e.code }),
  );

  constructor(options: SignatureEngineOptions = {}) {
    this.options = options;
    this.adapters = [...(options.adapters ?? []), ...createDefaultAdapters()];
    this.state = createInitialViewerState();
  }
  /** @internal Registers a host policy getter snapshotted on each load (#1636). */
  setSignaturePolicySource = (s?: () => SignaturePolicyOptions | undefined): void => {
    this.sigCtx.source = s;
  };
  registerAdapter(adapter: DocumentAdapter): void {
    const allowed = this.options.allowedAdapters;
    if (allowed && !allowed.includes(adapter.id)) return;
    this.adapters.unshift(adapter);
  }
  get trustedTypesPolicy(): SignatureEngineOptions["trustedTypesPolicy"] {
    return this.options.trustedTypesPolicy;
  }
  getState = (): ViewerState => this.state;
  isDocumentDirty = (): boolean => this.edits.documentDirty;
  /** @internal Stable across page edits, changes when a document is committed or cleared. */
  getDocumentGeneration = (): number | undefined => this.edits.active;
  /** @internal */ getOpeningRevision = (): number => this.edits.openedAt;
  /** @internal */ getEditRevision = (): number => this.edits.revision;
  /** @internal */ getPendingEdits = (): Promise<void> | null => this.edits.getPending();
  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => void this.listeners.delete(listener);
  }
  private setState(patch: Partial<ViewerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
  private isStaleRequest(reqId: number): boolean {
    return reqId !== this.loads.id || this.disposed;
  }
  private activateAdapter(adapter: DocumentAdapter): void {
    if (this.pendingPasswordAdapter && this.pendingPasswordAdapter !== adapter) {
      this.pendingPasswordAdapter.dispose();
    }
    this.pendingPasswordAdapter = null;
    if (this.activeAdapter && this.activeAdapter !== adapter) this.activeAdapter.dispose();
    this.activeAdapter = adapter;
  }
  private handleLoadFailure(err: VellumError, failedAdapter?: DocumentAdapter): void {
    const target = failedAdapter ?? this.activeAdapter;
    if (err.code === "INVALID_PASSWORD") {
      if (this.pendingPasswordAdapter && this.pendingPasswordAdapter !== target) {
        this.pendingPasswordAdapter.dispose();
      }
      this.pendingPasswordAdapter = target ?? null;
    } else {
      target?.dispose();
      this.pendingPasswordAdapter = null;
    }
    if (this.activeAdapter === target) this.activeAdapter = null;
    this.setState(createUnloadedStatePatch(err.message, err.code));
  }
  async load(source: DocumentSource, loadOptions?: LoadDocumentOptions): Promise<DocumentInfo> {
    if (this.disposed) throw new VellumError("DOCUMENT_OPEN_FAILED", "Engine has been disposed.");
    const {
      options: opts,
      adapters,
      roots,
    } = snapshotEngineLoad(this.options, this.adapters, loadOptions?.password);
    const sigPolicy = this.sigCtx.snapshot(this.options);
    const reqId = this.loads.begin(opts, (id) => {
      if (this.edits.active === id) this.setState({ errorCode: this.edits.pdfAborted() });
    });
    const prevAdapter = this.activeAdapter;
    const prevLoaded = this.state.loaded;
    let candidate: DocumentAdapter | undefined;
    this.setState({ loading: true, loadProgress: null, error: null, errorCode: null });
    try {
      const prog = await tryLoadProgressiveViaAdapter(adapters, source, opts, loadOptions);
      let docInfo: DocumentInfo;
      if (prog) {
        candidate = prog.adapter;
        docInfo = prog.docInfo;
      } else {
        checkRequest(opts);
        const resolved = await resolveDocumentSourceWithProgressive(
          source,
          loadOptions,
          opts.maxDocumentBytes,
          (p) => {
            if (this.isStaleRequest(reqId)) return;
            this.setState({ loadProgress: p });
            checkLocalSource(source, loadOptions?.signal);
            loadOptions?.onProgress?.(p);
          },
        );
        checkLocalSource(source, loadOptions?.signal);
        checkRequest(opts);
        candidate = findMatchingAdapter(adapters, resolved);
        docInfo = await candidate.load(resolved, opts);
      }
      if (this.isStaleRequest(reqId)) return docInfo;
      finishLoad(opts, true);
      this.activateAdapter(candidate);
      this.sigCtx.commit(roots, sigPolicy);
      this.edits.resetDocument(reqId);
      this.setState(loadedState(docInfo));
      return docInfo;
    } catch (err) {
      const vellumErr = toVellumError(err);
      if (this.isStaleRequest(reqId)) throw vellumErr;
      if (prevLoaded && prevAdapter) {
        this.activeAdapter = prevAdapter;
        this.setState({ loading: false, loadProgress: null, errorCode: this.edits.interruption });
      } else this.handleLoadFailure(vellumErr, candidate);
      throw vellumErr;
    } finally {
      finishLoad(opts, false);
      if (this.disposed && this.activeAdapter !== candidate) candidate?.dispose();
    }
  }

  async renderPage(p: number, c: HTMLCanvasElement, o?: Partial<RenderOptions>): Promise<void> {
    const doc = this.state.document;
    const warnings = doc?.warnings;
    await renderEnginePage(this.activeAdapter, this.state, p, c, undefined, o);
    // HWP can discover font warnings only after loading a page's SVG.
    if (doc && doc === this.state.document && doc.warnings !== warnings)
      this.setState({ document: doc });
  }
  supportsTiledRendering(): boolean {
    return typeof this.activeAdapter?.renderPageTiles === "function";
  }
  renderPageTiles(
    p: number,
    c: HTMLCanvasElement,
    vp: { scrollLeft: number; scrollTop: number; width: number; height: number },
    o?: Partial<RenderOptions>,
  ): Promise<number> {
    if (!this.supportsTiledRendering()) return this.renderPage(p, c, o).then(() => 0);
    return renderEnginePage(this.activeAdapter, this.state, p, c, vp, o);
  }
  async getPageText(p: number, opts?: { signal?: AbortSignal }) {
    return pdfOps.runEnginePageText(this.activeAdapter, this.state.document?.pages[p], p, opts);
  }
  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    if (!this.activeAdapter) throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    if (options?.regex) validateRegexPattern(query);
    if (!query.trim() || !this.activeAdapter.search) return { query, matches: [] };
    return this.activeAdapter.search(query, options);
  }
  async clearSearchIndex(): Promise<void> {
    if (!this.activeAdapter) throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    await this.requireAdapter().clearSearchIndex?.();
  }
  private requireAdapter(): DocumentAdapter {
    if (!this.activeAdapter) throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    return this.activeAdapter instanceof LazyDocumentAdapter
      ? (this.activeAdapter.getLoadedAdapter() ?? this.activeAdapter)
      : this.activeAdapter;
  }
  addAnnotation = async (a: Annotation): Promise<string> =>
    this.edits.annotation(this.requireAdapter().addAnnotation?.(a));
  removeAnnotation = async (id: string): Promise<boolean> =>
    this.edits.annotation(this.requireAdapter().removeAnnotation?.(id));
  updateAnnotation = async (a: Annotation): Promise<boolean> =>
    this.edits.annotation(this.requireAdapter().updateAnnotation?.(a));
  clearAnnotations = async (): Promise<boolean> =>
    this.edits.annotation(this.requireAdapter().clearAnnotations?.());
  listAnnotations = async (order?: "workspace"): Promise<Annotation[]> =>
    (await this.requireAdapter().listAnnotations?.(order)) ?? [];
  undo = async (): Promise<boolean> =>
    this.edits.annotation(this.requireAdapter().undo?.() ?? Promise.resolve(false));
  redo = async (): Promise<boolean> =>
    this.edits.annotation(this.requireAdapter().redo?.() ?? Promise.resolve(false));
  getHistoryState = async (): Promise<AnnotationHistoryState> =>
    (await this.requireAdapter().getHistoryState?.()) ?? { canUndo: false, canRedo: false };
  exportXfdf = async (): Promise<string> => exportEngineXfdf(this.requireAdapter());
  async importXfdf(xfdf: string, options?: ImportXfdfOptions): Promise<number> {
    return this.edits.importXfdf(this.requireAdapter(), xfdf, options);
  }
  exportAnnotationsJson = async (): Promise<string> =>
    (await this.requireAdapter().exportAnnotationsJson?.()) ?? "[]";

  private applyDocumentUpdate(docInfo: DocumentInfo): DocumentInfo {
    this.edits.documentChanged();
    const currentPage = Math.min(
      Math.max(1, this.state.currentPage),
      Math.max(1, docInfo.pageCount),
    );
    this.setState({ document: docInfo, currentPage });
    return docInfo;
  }

  private requirePageOp<K extends keyof DocumentAdapter>(key: K, label: string) {
    const adapter = this.requireAdapter();
    const fn = adapter[key];
    if (!fn) throw new VellumError("PAGE_OPERATION_FAILED", `Active adapter lacks ${label}.`);
    return { adapter, fn: fn as NonNullable<DocumentAdapter[K]> };
  }

  private makeDocGuard(): (msg: string) => void {
    // Cancel on a newer request, or on commit of a replacement already in flight.
    const reqId = this.loads.id;
    const target = this.edits.active;
    return (message) => {
      if (this.isStaleRequest(reqId) || this.edits.active !== target)
        throw new VellumError("PAGE_OPERATION_FAILED", message);
    };
  }
  private async guardedPageOp<K extends "deletePage" | "rotatePage" | "movePage">(
    key: K,
    label: string,
    call: (a: DocumentAdapter, fn: NonNullable<DocumentAdapter[K]>) => Promise<DocumentInfo>,
    changed = true,
  ): Promise<DocumentInfo> {
    return this.edits.track(async () => {
      const guard = this.makeDocGuard();
      const updated = await pdfOps.runGuardedEnginePageOp(
        this.requireAdapter(),
        key,
        label,
        guard,
        call,
      );
      guard(`${label} discarded: active document changed.`);
      return changed ? this.applyDocumentUpdate(updated) : updated;
    });
  }
  deletePage = (p: number) =>
    this.guardedPageOp("deletePage", "page deletion", (a, fn) => fn.call(a, p));
  rotatePage = (p: number, d: 90 | 180 | 270 = 90) =>
    this.guardedPageOp("rotatePage", "page rotation", (a, fn) => fn.call(a, p, d));
  movePage = (from: number, to: number) =>
    this.guardedPageOp("movePage", "page reordering", (a, fn) => fn.call(a, from, to), from !== to);
  async mergeDocument(source: DocumentSource): Promise<DocumentInfo> {
    return this.edits.track(async () => {
      const guard = this.makeDocGuard();
      const merged = await pdfOps.runGuardedMergeDocument(
        this.requireAdapter(),
        () => resolveDocumentSource(source, { maxDocumentBytes: this.options.maxDocumentBytes }),
        guard,
      );
      guard("Merge result discarded because the active document changed.");
      return this.applyDocumentUpdate(merged);
    });
  }
  saveDocument = async (options?: SaveDocumentOptions): Promise<Uint8Array> => {
    const o = checkedSaveOptions(options);
    const { adapter, fn } = this.requirePageOp("saveDocument", "document saving");
    assertSaveEncryptionSupported(o, this.state.document?.mimeType === "application/pdf");
    const block =
      o?.blockOnRemainingRedactionLocations ?? this.options.blockOnRemainingRedactionLocations;
    if (block && this.edits.remainingRedactionLocations.length > 0) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Redacted information may still exist in unredacted document elements.",
      );
    }
    return this.edits.save(() => fn.call(adapter, o), o?.includeAnnotations);
  };
  signDocument = async (options: PdfSignOptions): Promise<PdfSignResult> =>
    pdfOps.runEngineSignDocument(() => this.saveDocument(), options, this.options);
  verifySignatures = async (options?: import("./types.js").SignatureVerifyOptions) =>
    this.sigCtx.verify(this.requireAdapter(), options);
  validateCompliance = async () =>
    pdfOps.runEngineValidateCompliance(this.requireAdapter(), this.options);
  optimizeDocument = async (options?: import("./types.js").PdfOptimizeOptions) =>
    pdfOps.runEngineOptimizeDocument(this.requireAdapter(), options, this.options);
  convertToPdfA2b = async (options?: import("./pdfa-converter.js").PdfAConvertOptions) =>
    pdfOps.runEngineConvertToPdfA2b(this.requireAdapter(), options, this.options);
  getFormFields = async (p: number, opts?: { signal?: AbortSignal }) =>
    (await this.requireAdapter().getFormFields?.(p, opts)) ?? [];
  setFormFieldValue = (p: number, a: number, v: string | boolean): Promise<boolean> =>
    this.edits.form(this.requireAdapter().setFormFieldValue?.(p, a, v));
  getPageLinks = async (p: number, opts?: { signal?: AbortSignal }) =>
    (await this.requireAdapter().getPageLinks?.(p, opts)) ?? [];
  async extractPages(i: number[]): Promise<Uint8Array> {
    const { adapter, fn } = this.requirePageOp("extractPages", "page extraction");
    const doc = this.state.document;
    const { bytes, warnings } = await pdfOps.extractWithWarnings(fn.bind(adapter), i);
    if (doc && doc === this.state.document && pdfOps.applyExtractionWarnings(doc, warnings))
      this.setState({ document: doc });
    return bytes;
  }
  setLayerVisibility = (hiddenObjNums: number[]): Promise<void> =>
    this.edits.layers(this.requireAdapter().setLayerVisibility?.(hiddenObjNums));
  supportsRedaction(): boolean {
    if (!this.activeAdapter || !this.state.loaded || this.state.loading) return false;
    return typeof this.requireAdapter().applyRedactions === "function";
  }
  redactSearchMatches(q: string, o?: SearchOptions, r?: ApplyRedactionsOptions) {
    const opts = pdfOps.mergeRedactionOptions(r, this.options);
    const req = pdfOps.runGuardedRedactMatches(
      this.requireAdapter(),
      () => this.search(q, o),
      this.makeDocGuard(),
      collectRedactionRegions,
      opts,
    );
    return this.edits.redaction(req);
  }
  getRemainingRedactionLocations = () => this.edits.remainingRedactionLocations;
  async applyRedactions(regions: RedactionRegion[], options?: ApplyRedactionsOptions) {
    return this.edits.redaction(
      pdfOps.runEngineApplyRedactions(this.requireAdapter(), regions, options, this.options),
    );
  }

  setZoom = (zoom: number): void => {
    const clamped = Math.min(4, Math.max(0.25, Math.round(zoom * 100) / 100));
    if (clamped !== this.state.zoom) this.setState({ zoom: clamped });
  };
  rotateClockwise = (): void =>
    this.setState({ rotation: ((this.state.rotation + 90) % 360) as Rotation });
  setCurrentPage = (page: number): void => {
    const n = Math.min(this.state.document?.pageCount ?? 1, Math.max(1, Math.floor(page)));
    if (n !== this.state.currentPage) this.setState({ currentPage: n });
  };
  /** Closes the active document and resets viewer state so stale calls throw `DOCUMENT_NOT_LOADED` (#421). */
  clear(): void {
    this.loads.clear();
    this.edits.resetDocument();
    const pending = this.pendingPasswordAdapter;
    this.pendingPasswordAdapter = null;
    if (pending && pending !== this.activeAdapter) pending.dispose();
    this.activeAdapter?.dispose();
    this.activeAdapter = null;
    this.sigCtx.clear();
    this.setState(createUnloadedStatePatch());
  }
  dispose(): void {
    this.disposed = true;
    this.clear();
    this.listeners.clear();
  }
}
