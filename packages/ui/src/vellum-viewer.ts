import {
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type PdfSignatureReport,
  type RedactionResult,
  type SaveDocumentOptions,
  type VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import { LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { renderViewerShell } from "./components/viewer-shell.js";
import type { SidebarTab } from "./components/viewer-sidebar.js";
import type { ViewMode } from "./components/viewer-toolbar.js";
import { AnnotationController } from "./controllers/annotation-controller.js";
import { DEFAULT_MAX_CACHED_PAGES } from "./controllers/page-cache-controller.js";
import { SearchController } from "./controllers/search-controller.js";
import { TouchGestureController } from "./controllers/touch-gesture-controller.js";
import { createHostShellActions } from "./controllers/viewer-host-actions.js";
import {
  applyViewerRedactions,
  bindViewerHostListeners,
  closeViewerSignatureModal,
  createViewerEngine,
  goToViewerPage,
  handleViewerHostKeyDown,
  handleViewerSrcChange,
  loadViewerDocument,
  resetViewerCaches,
  runViewerPageMutation,
  setActiveViewerHost,
  syncViewerObserver,
  triggerViewerRerender,
  unbindViewerHostListeners,
} from "./controllers/viewer-lifecycle.js";
import { buildViewerPropsFromState } from "./controllers/viewer-shell-props.js";
import { ViewportRenderController } from "./controllers/viewport-render-controller.js";
import { ViewportScrollSync } from "./controllers/viewport-scroll.js";
import { annotationStyles } from "./styles/annotation-styles.js";
import { responsiveStyles } from "./styles/responsive-styles.js";
import { viewerStyles } from "./styles/viewer-styles.js";

export type ViewerTheme = "light" | "dark";

@customElement("vellum-viewer")
export class VellumViewerElement extends LitElement {
  static styles = [viewerStyles, annotationStyles, responsiveStyles];

  @property({ type: String, reflect: true }) theme: ViewerTheme = "light";
  @property({ type: String }) locale: VellumLocale = "en";
  @property({ type: Number, attribute: "max-cached-pages" }) maxCachedPages =
    DEFAULT_MAX_CACHED_PAGES;
  @property({ type: String, attribute: "assets-path" }) assetsPath = "/vellum-assets";
  @property({ type: String, attribute: "custom-font-url" }) customFontUrl = "";
  @property({ type: Boolean, attribute: "disable-browser-font-substitution" })
  disableBrowserFontSubstitution = false;
  @property({ type: String, attribute: "current-user" }) currentUser = "";
  @property({ type: Boolean, attribute: "read-only" }) readOnly = false;
  @property({ type: String }) src = "";

  @state() private viewerState!: ViewerState;
  @state() private sidebarOpen = true;
  @state() private sidebarTab: SidebarTab = "thumbnails";
  @state() private searchOpen = false;
  @state() private signatureModalOpen = false;
  @state() private signatureReport: PdfSignatureReport | null = null;
  @state() private signaturePanelOpen = false;
  @state() private passwordModalOpen = false;
  @state() private passwordError = "";
  @state() private redacting = false;
  @state() private viewMode: ViewMode = "continuous";

  private engine!: VellumEngine;
  private pendingPasswordSource: { source: DocumentSource; options?: LoadDocumentOptions } | null =
    null;
  private unsubscribe: (() => void) | null = null;
  private initialSrcLoadedInConnect: string | null = null;
  private lastLoadedSource: DocumentSource | null = null;
  private loadEpoch = 0;
  private readonly renderer = new ViewportRenderController();
  private readonly scrollSync = new ViewportScrollSync();
  private readonly touchGestures = new TouchGestureController();
  private readonly search = new SearchController();
  private readonly annotations = new AnnotationController();
  private readonly onWindowKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
  private readonly onActivateHost = () => setActiveViewerHost(this);
  private readonly patch = (next: Record<string, unknown>) => Object.assign(this, next);

  private readonly shellActions = (() => {
    const self = this;
    return createHostShellActions({
      addEventListener: (...a: Parameters<HTMLElement["addEventListener"]>) =>
        self.addEventListener(...a),
      removeEventListener: (...a: Parameters<HTMLElement["removeEventListener"]>) =>
        self.removeEventListener(...a),
      dispatchEvent: (e: Event) => self.dispatchEvent(e),
      get renderRoot() {
        return self.renderRoot;
      },
      get locale() {
        return self.locale;
      },
      getEngine: () => self.engine,
      getViewerState: () => self.viewerState,
      getUi: () => ({
        sidebarOpen: self.sidebarOpen,
        searchOpen: self.searchOpen,
        theme: self.theme,
      }),
      getSignaturePanelOpen: () => self.signaturePanelOpen,
      getPendingPasswordSource: () => self.pendingPasswordSource,
      patch: self.patch,
      renderer: self.renderer,
      search: self.search,
      annotations: self.annotations,
      loadDocument: (s, o) => self.loadDocument(s, o),
      mergeDocument: (s) => self.mergeDocument(s),
      extractPages: (i) => self.extractPages(i),
      saveDocument: (o) => self.saveDocument(o),
      exportXfdf: () => self.exportXfdf(),
      importXfdf: (x) => self.importXfdf(x),
      applyRedactions: () => self.applyRedactions(),
      goToPage: (p) => self.goToPage(p),
      runPageMutation: (op) => self.runPageMutation(op),
      refreshAfterChange: () => self.refreshAfterDocumentChange(),
      triggerRerender: () => self.triggerRerender(),
      emitError: (e) => self.emitError(e),
      emitMutation: (p) => self.emitMutation(p),
      requestUpdate: () => self.requestUpdate(),
    });
  })();

  connectedCallback(): void {
    super.connectedCallback();
    this.renderer.setLimit(this.maxCachedPages);
    this.initEngine();
    bindViewerHostListeners(this, this.onActivateHost, this.onWindowKeyDown);
    if (this.src) {
      this.initialSrcLoadedInConnect = this.src;
      void this.loadDocument(this.src);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    unbindViewerHostListeners(this, this.onActivateHost, this.onWindowKeyDown);
    this.scrollSync.detach();
    this.touchGestures.detach();
    this.renderer.disconnect();
    this.resetCaches();
    this.initialSrcLoadedInConnect = null;
    this.unsubscribe?.();
    this.engine?.dispose();
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("maxCachedPages")) this.renderer.setLimit(this.maxCachedPages);
    if (changed.has("viewMode")) this.scrollSync.setEnabled(this.viewMode !== "single");
    if (changed.has("currentUser") || changed.has("readOnly"))
      this.annotations.permissions = {
        currentUser: this.currentUser || null,
        readOnly: this.readOnly,
      };
    if (changed.has("src"))
      handleViewerSrcChange(
        this.src,
        changed.get("src"),
        this.initialSrcLoadedInConnect,
        () => {
          this.initialSrcLoadedInConnect = null;
        },
        (s) => void this.loadDocument(s),
        () => this.clearDocument(),
      );
    if (changed.has("viewerState")) this.setupObserver(false);
  }

  private initEngine(): void {
    this.unsubscribe?.();
    this.engine?.dispose();
    this.engine = createViewerEngine({
      assetsPath: this.assetsPath,
      customFontUrl: this.customFontUrl,
      disableBrowserFontSubstitution: this.disableBrowserFontSubstitution,
      locale: this.locale,
    });
    this.unsubscribe = this.engine.subscribe((next) => {
      this.viewerState = next;
    });
  }

  clearDocument(): void {
    this.loadEpoch += 1;
    this.lastLoadedSource = null;
    this.resetCaches();
    this.patch({ passwordModalOpen: false, passwordError: "", pendingPasswordSource: null });
    this.engine.clear();
  }
  getLastLoadedSource(): DocumentSource | null {
    return this.lastLoadedSource;
  }

  getEngine(): VellumEngine {
    return this.engine;
  }
  async exportXfdf(): Promise<string> {
    return this.annotations.exportXfdf(this.engine);
  }
  async importXfdf(xml: string): Promise<number> {
    const count = await this.annotations.importXfdf(this.engine, xml);
    this.requestUpdate();
    return count;
  }
  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    return this.engine.saveDocument(options);
  }
  async extractPages(pageIndices: number[]): Promise<Uint8Array> {
    return this.engine.extractPages(pageIndices);
  }
  async mergeDocument(source: DocumentSource): Promise<void> {
    await this.runPageMutation(() => this.engine.mergeDocument(source));
  }

  async applyRedactions(): Promise<RedactionResult> {
    return applyViewerRedactions(
      this.annotations,
      this.engine,
      (v) => {
        this.redacting = v;
      },
      () => this.refreshAfterDocumentChange(),
      (err) => this.emitError(err),
    );
  }

  async loadDocument(source: DocumentSource, options?: LoadDocumentOptions): Promise<void> {
    this.lastLoadedSource = source;
    const epoch = ++this.loadEpoch;
    await loadViewerDocument(
      {
        engine: this.engine,
        renderRoot: this.renderRoot,
        renderer: this.renderer,
        annotations: this.annotations,
        locale: this.locale,
        getEpoch: () => epoch,
        isCurrentEpoch: (e) => e === this.loadEpoch,
        getViewerState: () => this.viewerState,
        updateComplete: this.updateComplete,
        resetCaches: () => this.resetCaches(),
        setupObserver: (f) => this.setupObserver(f),
        patch: (next) => Object.assign(this, next),
        emitDocumentLoad: (doc) => this.emit("document-load", doc),
        emitError: (err) => this.emitError(err),
        requestUpdate: () => this.requestUpdate(),
      },
      source,
      options,
    );
  }

  goToPage(pageNumber: number): void {
    goToViewerPage(
      pageNumber,
      this.engine,
      this.renderRoot,
      this.renderer,
      this.scrollSync,
      () => this.viewerState.currentPage,
      () => this.requestUpdate(),
      (page) => this.emit("page-change", { page }),
      () => this.updateComplete,
      () => this.setupObserver(false),
    );
  }

  private emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
  private emitError(err: unknown): void {
    this.emit("viewer-error", { message: err instanceof Error ? err.message : String(err) });
  }
  private resetCaches(): void {
    resetViewerCaches(this.renderer, this.search, this.annotations, this.patch);
  }
  private setupObserver(forceRerender: boolean): void {
    syncViewerObserver(
      this.renderRoot,
      this.viewerState,
      this.engine,
      this.renderer,
      this.scrollSync,
      this.viewMode,
      forceRerender,
      () => this.requestUpdate(),
      (page) => this.emit("page-change", { page }),
    );
    const vp = this.renderRoot.querySelector<HTMLElement>(".viewport");
    if (vp)
      this.touchGestures.attach(
        vp,
        () => this.viewerState?.zoom ?? 1,
        (z) => {
          this.engine.setZoom(z);
          this.triggerRerender();
        },
      );
  }
  private refreshAfterDocumentChange(): void {
    this.renderer.clearTexts();
    this.search.clear();
    this.triggerRerender();
    this.requestUpdate();
  }
  private async runPageMutation(op: () => Promise<unknown>): Promise<void> {
    await runViewerPageMutation(
      op,
      () => this.refreshAfterDocumentChange(),
      (err) => this.emitError(err),
    );
  }
  private triggerRerender(): void {
    triggerViewerRerender(
      this.renderer,
      this.renderRoot,
      this.engine,
      this.viewerState,
      this.updateComplete,
      (f) => this.setupObserver(f),
    );
  }

  private handleKeyDown(event: KeyboardEvent): void {
    handleViewerHostKeyDown({
      host: this,
      event,
      engine: this.engine,
      renderRoot: this.renderRoot,
      hasDocument: Boolean(this.viewerState?.document),
      annotations: this.annotations,
      signatureModalOpen: this.signatureModalOpen,
      searchOpen: this.searchOpen,
      updateComplete: this.updateComplete,
      emitMutation: (p) => this.emitMutation(p),
      onOpenSearch: () => this.patch({ searchOpen: true }),
      onCloseSignatureModal: () =>
        closeViewerSignatureModal(this.annotations, this.patch, () => this.requestUpdate()),
      onCloseSearch: () => {
        this.patch({ searchOpen: false });
        this.search.clear();
      },
      requestUpdate: () => this.requestUpdate(),
    });
  }

  private emitMutation(promise: Promise<unknown>): void {
    void promise
      .then(() => this.requestUpdate())
      .catch((err) => {
        this.emitError(err);
        this.requestUpdate();
      });
  }

  render() {
    const r = this.renderer;
    const base = {
      viewerState: this.viewerState,
      messages: getMessages(this.locale).ui,
      sidebarOpen: this.sidebarOpen,
      sidebarTab: this.sidebarTab,
      thumbWindowCenterPage: r.thumbCenterPage,
      searchOpen: this.searchOpen,
      signatureModalOpen: this.signatureModalOpen,
      signatureReport: this.signatureReport,
      signaturePanelOpen: this.signaturePanelOpen,
      passwordModalOpen: this.passwordModalOpen,
      passwordError: this.passwordError,
      redacting: this.redacting,
      viewMode: this.viewMode,
      theme: this.theme,
      pageTexts: r.pageTexts,
      pageFormFields: r.pageFormFields,
      pageLinks: r.pageLinks,
      search: this.search,
      annotations: this.annotations,
      engine: this.engine,
    };
    return renderViewerShell(buildViewerPropsFromState(base, this.shellActions));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-viewer": VellumViewerElement;
  }
}
