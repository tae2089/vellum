import {
  type AnnotationPoint,
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type RedactionResult,
  type SaveDocumentOptions,
  type SearchMatch,
  VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import { LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { renderViewerShell } from "./components/viewer-shell.js";
import type { SidebarTab } from "./components/viewer-sidebar.js";
import { AnnotationController } from "./controllers/annotation-controller.js";
import { dispatchPdfSave, dispatchXfdfExport } from "./controllers/document-io.js";
import { dispatchViewerShortcut } from "./controllers/keyboard-controller.js";
import { DEFAULT_MAX_CACHED_PAGES } from "./controllers/page-cache-controller.js";
import { SearchController } from "./controllers/search-controller.js";
import { buildViewerShellProps, isInvalidPasswordError } from "./controllers/viewer-shell-props.js";
import {
  computeFitWidthZoom,
  focusSearchInput,
  scrollToPageSlot,
} from "./controllers/viewport-dom.js";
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
  @property({ type: String }) src = "";

  @state() private viewerState!: ViewerState;
  @state() private sidebarOpen = true;
  @state() private sidebarTab: SidebarTab = "thumbnails";
  @state() private searchOpen = false;
  @state() private signatureModalOpen = false;
  @state() private passwordModalOpen = false;
  @state() private passwordError = "";
  @state() private redacting = false;

  private engine!: VellumEngine;
  private pendingPasswordSource: { source: DocumentSource; options?: LoadDocumentOptions } | null =
    null;
  private unsubscribe: (() => void) | null = null;
  private readonly renderer = new ViewportRenderController();
  private readonly search = new SearchController();
  private readonly annotations = new AnnotationController();
  private readonly onWindowKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);

  connectedCallback(): void {
    super.connectedCallback();
    this.renderer.setLimit(this.maxCachedPages);
    this.engine = new VellumEngine({ assetsPath: this.assetsPath, locale: this.locale });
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

  private async runSearch(): Promise<void> {
    await this.search.execute(
      this.engine,
      () => this.requestUpdate(),
      (m) => this.focusSearchMatch(m),
    );
  }

  private focusSearchMatch(match: SearchMatch | null): void {
    if (match) this.goToPage(match.pageIndex + 1);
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

  private handleFitWidth(): void {
    const first = this.viewerState?.document?.pages[0];
    if (!first) return;
    const zoom = computeFitWidthZoom(this.renderRoot, first, this.viewerState.rotation);
    if (zoom === null) return;
    this.engine.setZoom(zoom);
    this.triggerRerender();
  }

  private handleKeyDown(event: KeyboardEvent): void {
    dispatchViewerShortcut(event, {
      hasDocument: Boolean(this.viewerState?.document),
      canUndo: this.annotations.history.canUndo,
      canRedo: this.annotations.history.canRedo,
      hasSelectedAnnotation: Boolean(this.annotations.selectedId),
      signatureModalOpen: this.signatureModalOpen,
      searchOpen: this.searchOpen,
      hasActiveToolOrSelection:
        this.annotations.tool !== "select" || Boolean(this.annotations.selectedId),
      onOpenSearch: () => {
        this.searchOpen = true;
        void this.updateComplete.then(() => focusSearchInput(this.renderRoot));
      },
      onUndo: () => this.emitMutation(this.annotations.undo(this.engine)),
      onRedo: () => this.emitMutation(this.annotations.redo(this.engine)),
      onDeleteSelected: () => this.emitMutation(this.annotations.removeSelected(this.engine)),
      onCloseSignatureModal: () => this.closeSignatureModal(),
      onCloseSearch: () => this.closeSearch(),
      onResetSelection: () => this.resetSelection(),
    });
  }

  private closeSearch(): void {
    this.searchOpen = false;
    this.search.clear();
  }

  private resetSelection(): void {
    this.annotations.setTool("select");
    this.annotations.selectAnnotation(null);
    this.requestUpdate();
  }

  private closeSignatureModal(): void {
    this.signatureModalOpen = false;
    if (this.annotations.tool === "signature" && !this.annotations.pendingSignatureDataUrl) {
      this.annotations.setTool("select");
    }
    this.requestUpdate();
  }

  private async handleXfdfExport(): Promise<void> {
    dispatchXfdfExport(this, await this.exportXfdf());
  }

  private async handleSavePdf(options?: SaveDocumentOptions): Promise<void> {
    try {
      dispatchPdfSave(this, await this.saveDocument(options), this.viewerState?.document?.title);
    } catch (err) {
      this.emitError(err);
    }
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
    if (this.pendingPasswordSource)
      void this.loadDocument(this.pendingPasswordSource.source, {
        ...this.pendingPasswordSource.options,
        password,
      });
  }
  private cancelPassword(): void {
    this.passwordModalOpen = false;
    this.passwordError = "";
    this.pendingPasswordSource = null;
  }
  private pickFile(id: string): void {
    this.renderRoot.querySelector<HTMLInputElement>(id)?.click();
  }

  render() {
    return renderViewerShell(
      buildViewerShellProps({
        viewerState: this.viewerState,
        messages: getMessages(this.locale).ui,
        sidebarOpen: this.sidebarOpen,
        sidebarTab: this.sidebarTab,
        searchOpen: this.searchOpen,
        signatureModalOpen: this.signatureModalOpen,
        passwordModalOpen: this.passwordModalOpen,
        passwordError: this.passwordError,
        redacting: this.redacting,
        theme: this.theme,
        pageTexts: this.renderer.pageTexts,
        pageFormFields: this.renderer.pageFormFields,
        onFormFieldChange: (p, a, v) =>
          this.renderer.updateFormField(p, a, v, this.engine, (e) => this.emitError(e)),
        search: this.search,
        annotations: this.annotations,
        engine: this.engine,
        toggleSidebar: () => {
          this.sidebarOpen = !this.sidebarOpen;
        },
        selectSidebarTab: (tab) => {
          this.sidebarTab = tab;
        },
        toggleSearch: () => {
          this.searchOpen = !this.searchOpen;
          if (!this.searchOpen) this.search.clear();
        },
        toggleTheme: () => {
          this.theme = this.theme === "light" ? "dark" : "light";
        },
        pickFile: (selector) => this.pickFile(selector),
        loadDocument: (source) => this.loadDocument(source),
        mergeDocument: (source) => this.mergeDocument(source),
        savePdf: () => void this.handleSavePdf(),
        flattenPdf: () => void this.handleSavePdf({ includeAnnotations: true, flatten: true }),
        goToPage: (p) => this.goToPage(p),
        runPageMutation: (op) => this.runPageMutation(op),
        triggerRerender: () => this.triggerRerender(),
        handleFitWidth: () => this.handleFitWidth(),
        runSearch: () => this.runSearch(),
        focusSearchMatch: (match) => this.focusSearchMatch(match),
        closeSearch: () => this.closeSearch(),
        openSignatureModal: () => {
          this.signatureModalOpen = true;
        },
        applySignature: (dataUrl) => {
          this.signatureModalOpen = false;
          this.annotations.setSignatureDataUrl(dataUrl);
          this.requestUpdate();
        },
        closeSignatureModal: () => this.closeSignatureModal(),
        submitPassword: (p) => this.submitPassword(p),
        cancelPassword: () => this.cancelPassword(),
        emitMutation: (promise) => this.emitMutation(promise),
        applyRedactions: () => this.applyRedactions(),
        exportXfdf: () => void this.handleXfdfExport(),
        importXfdf: (xml) => this.importXfdf(xml),
        emitError: (err) => this.emitError(err),
        handleAnnotPointerStart: (p, pt) => this.handleAnnotPointerStart(p, pt),
        handleAnnotPointerEnd: () => this.handleAnnotPointerEnd(),
        requestUpdate: () => this.requestUpdate(),
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-viewer": VellumViewerElement;
  }
}
