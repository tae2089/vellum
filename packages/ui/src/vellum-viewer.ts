import {
  type AnnotationPoint,
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type PdfSignatureReport,
  type RedactionResult,
  type SaveDocumentOptions,
  VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import { LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { renderViewerShell } from "./components/viewer-shell.js";
import type { SidebarTab } from "./components/viewer-sidebar.js";
import type { ViewMode } from "./components/viewer-toolbar.js";
import { AnnotationController } from "./controllers/annotation-controller.js";
import { dispatchViewerShortcut } from "./controllers/keyboard-controller.js";
import { DEFAULT_MAX_CACHED_PAGES } from "./controllers/page-cache-controller.js";
import { SearchController } from "./controllers/search-controller.js";
import { createViewerShellActions, focusViewerSearch } from "./controllers/viewer-actions.js";
import {
  buildViewerPropsFromState,
  createViewerKeyArgs,
  isInvalidPasswordError,
} from "./controllers/viewer-shell-props.js";
import { scrollToPageSlot } from "./controllers/viewport-dom.js";
import { ViewportRenderController } from "./controllers/viewport-render-controller.js";
import { annotationStyles } from "./styles/annotation-styles.js";
import { viewerStyles } from "./styles/viewer-styles.js";

export type ViewerTheme = "light" | "dark";

@customElement("vellum-viewer")
export class VellumViewerElement extends LitElement {
  static styles = [viewerStyles, annotationStyles];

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
  private readonly renderer = new ViewportRenderController();
  private readonly search = new SearchController();
  private readonly annotations = new AnnotationController();
  private readonly onWindowKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);

  private readonly shellActions = createViewerShellActions({
    host: this,
    renderRoot: () => this.renderRoot,
    getEngine: () => this.engine,
    getViewerState: () => this.viewerState,
    getUi: () => ({
      sidebarOpen: this.sidebarOpen,
      searchOpen: this.searchOpen,
      theme: this.theme,
    }),
    patch: (next) => Object.assign(this, next),
    renderer: this.renderer,
    search: this.search,
    annotations: this.annotations,
    loadDocument: (s, o) => this.loadDocument(s, o),
    mergeDocument: (s) => this.mergeDocument(s),
    extractPages: (i) => this.extractPages(i),
    saveDocument: (o) => this.saveDocument(o),
    exportXfdf: () => this.exportXfdf(),
    importXfdf: (x) => this.importXfdf(x),
    applyRedactions: () => this.applyRedactions(),
    goToPage: (p) => this.goToPage(p),
    runPageMutation: (op) => this.runPageMutation(op),
    refreshAfterChange: () => this.refreshAfterDocumentChange(),
    triggerRerender: () => this.triggerRerender(),
    emitError: (e) => this.emitError(e),
    emitMutation: (p) => this.emitMutation(p),
    handleAnnotStart: (p, pt) => this.handleAnnotPointerStart(p, pt),
    handleAnnotEnd: () => this.handleAnnotPointerEnd(),
    closeSignatureModal: () => this.closeSignatureModal(),
    toggleSignaturePanel: () => {
      this.signaturePanelOpen = !this.signaturePanelOpen;
    },
    closeSignaturePanel: () => {
      this.signaturePanelOpen = false;
    },
    submitPassword: (p) => this.submitPassword(p),
    cancelPassword: () => this.cancelPassword(),
    requestUpdate: () => this.requestUpdate(),
  });

  connectedCallback(): void {
    super.connectedCallback();
    this.renderer.setLimit(this.maxCachedPages);
    this.engine = new VellumEngine({
      assetsPath: this.assetsPath,
      customFontUrl: this.customFontUrl || undefined,
      disableBrowserFontSubstitution: this.disableBrowserFontSubstitution,
      locale: this.locale,
    });
    this.unsubscribe = this.engine.subscribe((next) => {
      this.viewerState = next;
    });
    if (typeof window !== "undefined") window.addEventListener("keydown", this.onWindowKeyDown);
    if (this.src) void this.loadDocument(this.src);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.onWindowKeyDown);
    this.renderer.disconnect();
    this.resetCaches();
    this.unsubscribe?.();
    this.engine?.dispose();
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("maxCachedPages")) this.renderer.setLimit(this.maxCachedPages);
    if (changed.has("currentUser") || changed.has("readOnly"))
      this.annotations.permissions = {
        currentUser: this.currentUser || null,
        readOnly: this.readOnly,
      };
    if (changed.has("src") && this.src) void this.loadDocument(this.src);
    if (changed.has("viewerState")) this.setupObserver(false);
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
    this.redacting = true;
    try {
      const result = await this.annotations.applyPendingRedactions(this.engine);
      this.refreshAfterDocumentChange();
      return result;
    } catch (err) {
      this.emitError(err);
      throw err;
    } finally {
      this.redacting = false;
    }
  }

  async loadDocument(source: DocumentSource, options?: LoadDocumentOptions): Promise<void> {
    this.resetCaches();
    try {
      const doc = await this.engine.load(source, options);
      this.passwordModalOpen = false;
      this.passwordError = "";
      this.pendingPasswordSource = null;
      this.emit("document-load", doc);
      await this.updateComplete;
      this.setupObserver(true);
      void this.renderer.renderThumbnails(
        this.renderRoot,
        doc,
        this.engine,
        this.viewerState.rotation,
      );
      void this.annotations.syncFromEngine(this.engine).then(() => this.requestUpdate());
      if (doc.mimeType === "application/pdf") {
        void this.engine.verifySignatures().then((report) => {
          this.signatureReport = report;
        });
      }
    } catch (err) {
      if (isInvalidPasswordError(err, this.viewerState?.errorCode)) {
        this.pendingPasswordSource = { source, options };
        this.passwordModalOpen = true;
        this.passwordError =
          options?.password !== undefined ? getMessages(this.locale).ui.incorrectPassword : "";
        return;
      }
      this.emitError(err);
    }
  }

  goToPage(pageNumber: number): void {
    this.engine.setCurrentPage(pageNumber);
    scrollToPageSlot(this.renderRoot, pageNumber);
    this.renderer.renderPageNow(
      this.renderRoot,
      this.viewerState.currentPage - 1,
      this.engine,
      () => this.requestUpdate(),
    );
    this.emit("page-change", { page: this.viewerState.currentPage });
  }

  private emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private emitError(err: unknown): void {
    this.emit("viewer-error", { message: err instanceof Error ? err.message : String(err) });
  }

  private resetCaches(): void {
    this.renderer.reset();
    this.search.clear();
    this.annotations.reset();
    this.signatureReport = null;
    this.signaturePanelOpen = false;
  }

  private setupObserver(forceRerender: boolean): void {
    this.renderer.setupObserver(
      this.renderRoot,
      this.viewerState?.document ?? null,
      this.engine,
      () => this.requestUpdate(),
      forceRerender,
    );
  }

  private refreshAfterDocumentChange(): void {
    this.renderer.clearTexts();
    this.search.clear();
    this.triggerRerender();
    this.requestUpdate();
  }

  private async runPageMutation(op: () => Promise<unknown>): Promise<void> {
    try {
      await op();
      this.refreshAfterDocumentChange();
    } catch (err) {
      this.emitError(err);
    }
  }

  private triggerRerender(): void {
    this.renderer.clearPageCache();
    void this.updateComplete.then(() => {
      this.setupObserver(true);
      void this.renderer.renderThumbnails(
        this.renderRoot,
        this.viewerState?.document ?? null,
        this.engine,
        this.viewerState.rotation,
      );
    });
  }

  private handleKeyDown(event: KeyboardEvent): void {
    dispatchViewerShortcut(
      event,
      createViewerKeyArgs(
        Boolean(this.viewerState?.document),
        this.annotations,
        this.signatureModalOpen,
        this.searchOpen,
        {
          onOpenSearch: () => {
            this.searchOpen = true;
            void this.updateComplete.then(() => focusViewerSearch(this.renderRoot));
          },
          onUndo: () => this.emitMutation(this.annotations.undo(this.engine)),
          onRedo: () => this.emitMutation(this.annotations.redo(this.engine)),
          onDeleteSelected: () => this.emitMutation(this.annotations.removeSelected(this.engine)),
          onCloseSignatureModal: () => this.closeSignatureModal(),
          onCloseSearch: () => {
            this.searchOpen = false;
            this.search.clear();
          },
          onResetSelection: () => {
            this.annotations.setTool("select");
            this.annotations.selectAnnotation(null);
            this.requestUpdate();
          },
        },
      ),
    );
  }

  private closeSignatureModal(): void {
    this.signatureModalOpen = false;
    if (this.annotations.tool === "signature" && !this.annotations.pendingSignatureDataUrl) {
      this.annotations.setTool("select");
    }
    this.requestUpdate();
  }

  private handleAnnotPointerStart(pageIndex: number, point: AnnotationPoint): void {
    const note = this.annotations.startDraft(
      pageIndex,
      point,
      this.viewerState.rotation,
      getMessages(this.locale).ui.note,
    );
    if (note) this.emitMutation(this.annotations.addAnnotation(this.engine, note));
    else this.requestUpdate();
  }

  private handleAnnotPointerEnd(): void {
    const created = this.annotations.finishDraft();
    this.requestUpdate();
    if (created) this.emitMutation(this.annotations.addAnnotation(this.engine, created));
  }

  private emitMutation(promise: Promise<unknown>): void {
    void promise.then(() => this.requestUpdate());
  }

  private submitPassword(password: string): void {
    if (this.pendingPasswordSource) {
      void this.loadDocument(this.pendingPasswordSource.source, {
        ...this.pendingPasswordSource.options,
        password,
      });
    }
  }

  private cancelPassword(): void {
    this.passwordModalOpen = false;
    this.passwordError = "";
    this.pendingPasswordSource = null;
  }

  render() {
    return renderViewerShell(
      buildViewerPropsFromState(
        {
          viewerState: this.viewerState,
          messages: getMessages(this.locale).ui,
          sidebarOpen: this.sidebarOpen,
          sidebarTab: this.sidebarTab,
          searchOpen: this.searchOpen,
          signatureModalOpen: this.signatureModalOpen,
          signatureReport: this.signatureReport,
          signaturePanelOpen: this.signaturePanelOpen,
          passwordModalOpen: this.passwordModalOpen,
          passwordError: this.passwordError,
          redacting: this.redacting,
          viewMode: this.viewMode,
          theme: this.theme,
          pageTexts: this.renderer.pageTexts,
          pageFormFields: this.renderer.pageFormFields,
          pageLinks: this.renderer.pageLinks,
          search: this.search,
          annotations: this.annotations,
          engine: this.engine,
        },
        this.shellActions,
      ),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-viewer": VellumViewerElement;
  }
}
