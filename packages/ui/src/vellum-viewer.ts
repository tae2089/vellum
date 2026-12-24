import {
  type AnnotationPoint,
  type DocumentSource,
  getMessages,
  type RedactionResult,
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
import {
  dispatchPdfSave,
  dispatchXfdfExport,
  readSelectedTextFile,
  takeSelectedFile,
} from "./controllers/document-io.js";
import { DEFAULT_MAX_CACHED_PAGES } from "./controllers/page-cache-controller.js";
import { printDocumentHighDpi } from "./controllers/print-controller.js";
import { SearchController } from "./controllers/search-controller.js";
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
  @state() private redacting = false;

  private engine!: VellumEngine;
  private unsubscribe: (() => void) | null = null;
  private readonly renderer = new ViewportRenderController();
  private readonly search = new SearchController();
  private readonly annotations = new AnnotationController();

  connectedCallback(): void {
    super.connectedCallback();
    this.renderer.setLimit(this.maxCachedPages);
    this.engine = new VellumEngine({ assetsPath: this.assetsPath, locale: this.locale });
    this.unsubscribe = this.engine.subscribe((next) => {
      this.viewerState = next;
    });
    if (this.src) void this.loadDocument(this.src);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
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

  async saveDocument(): Promise<Uint8Array> {
    return this.engine.saveDocument();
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

  async loadDocument(source: DocumentSource): Promise<void> {
    this.resetCaches();
    try {
      const doc = await this.engine.load(source);
      this.dispatchEvent(
        new CustomEvent("document-load", { detail: doc, bubbles: true, composed: true }),
      );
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
      this.emitError(err);
    }
  }

  goToPage(pageNumber: number): void {
    this.engine.setCurrentPage(pageNumber);
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    const slot = this.renderRoot.querySelector<HTMLElement>(
      `.page-slot[data-page="${pageNumber - 1}"]`,
    );
    if (viewport && slot) {
      viewport.scrollTo({ top: Math.max(0, slot.offsetTop - 24), behavior: "smooth" });
    }
    this.dispatchEvent(
      new CustomEvent("page-change", {
        detail: { page: this.viewerState.currentPage },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitError(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.dispatchEvent(
      new CustomEvent("viewer-error", { detail: { message }, bubbles: true, composed: true }),
    );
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
    const query = this.search.query.trim();
    if (!query) {
      this.search.clear();
      return this.requestUpdate();
    }
    this.search.setSearching(query);
    this.requestUpdate();
    try {
      const active = this.search.setResult(await this.engine.search(query));
      this.requestUpdate();
      this.focusSearchMatch(active);
    } catch {
      this.search.setResult({ query, matches: [] });
      this.requestUpdate();
    }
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
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    const first = this.viewerState?.document?.pages[0];
    if (!viewport || !first) return;
    const base = this.viewerState.rotation % 180 !== 0 ? first.height : first.width;
    this.engine.setZoom(Math.max(200, viewport.clientWidth - 64) / base);
    this.triggerRerender();
  }

  private async handleXfdfExport(): Promise<void> {
    dispatchXfdfExport(this, await this.exportXfdf());
  }

  private async handleSavePdf(): Promise<void> {
    try {
      dispatchPdfSave(this, await this.saveDocument(), this.viewerState?.document?.title);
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

  private pickFile(id: string): void {
    this.renderRoot.querySelector<HTMLInputElement>(id)?.click();
  }

  render() {
    return renderViewerShell({
      viewerState: this.viewerState,
      messages: getMessages(this.locale).ui,
      sidebarOpen: this.sidebarOpen,
      sidebarTab: this.sidebarTab,
      searchOpen: this.searchOpen,
      signatureModalOpen: this.signatureModalOpen,
      redacting: this.redacting,
      theme: this.theme,
      pageTexts: this.renderer.pageTexts,
      search: this.search,
      annotations: this.annotations,
      onToggleSidebar: () => {
        this.sidebarOpen = !this.sidebarOpen;
      },
      onSelectSidebarTab: (tab) => {
        this.sidebarTab = tab;
      },
      onToggleSearch: () => {
        this.searchOpen = !this.searchOpen;
        if (!this.searchOpen) this.search.clear();
      },
      onOpenFileClick: () => this.pickFile("#file-picker"),
      onFileInputChange: (e) => {
        const file = takeSelectedFile(e);
        if (file) void this.loadDocument(file);
      },
      onMergePdfClick: () => this.pickFile("#merge-picker"),
      onMergePdfFile: (e) => {
        const file = takeSelectedFile(e);
        if (file) void this.mergeDocument(file);
      },
      onSavePdf: () => void this.handleSavePdf(),
      onDropFile: (file) => void this.loadDocument(file),
      onGoToPage: (p) => this.goToPage(p),
      onRotatePage: (p) => void this.runPageMutation(() => this.engine.rotatePage(p, 90)),
      onMovePage: (from, to) => void this.runPageMutation(() => this.engine.movePage(from, to)),
      onDeletePage: (p) => void this.runPageMutation(() => this.engine.deletePage(p)),
      onZoomChange: (d) => {
        this.engine.setZoom(this.viewerState.zoom + d);
        this.triggerRerender();
      },
      onFitWidth: () => this.handleFitWidth(),
      onRotate: () => {
        this.engine.rotateClockwise();
        this.triggerRerender();
      },
      onPrint: () =>
        void printDocumentHighDpi(this.engine, { rotation: this.viewerState.rotation }).catch(
          (err) => this.emitError(err),
        ),
      onToggleTheme: () => {
        this.theme = this.theme === "light" ? "dark" : "light";
      },
      onSearchQueryChange: (q) => {
        this.search.query = q;
        this.search.hasSearched = false;
        this.requestUpdate();
      },
      onSearchSubmit: () => void this.runSearch(),
      onSearchNext: () => {
        this.focusSearchMatch(this.search.nextMatch());
        this.requestUpdate();
      },
      onSearchPrev: () => {
        this.focusSearchMatch(this.search.prevMatch());
        this.requestUpdate();
      },
      onSearchClose: () => {
        this.searchOpen = false;
        this.search.clear();
      },
      onSelectTool: (tool) => {
        if (tool === "signature") {
          this.signatureModalOpen = true;
          return;
        }
        this.annotations.setTool(tool);
        this.requestUpdate();
      },
      onSignatureApply: (dataUrl) => {
        this.signatureModalOpen = false;
        this.annotations.setSignatureDataUrl(dataUrl);
        this.requestUpdate();
      },
      onSignatureClose: () => {
        this.signatureModalOpen = false;
        if (this.annotations.tool === "signature" && !this.annotations.pendingSignatureDataUrl) {
          this.annotations.setTool("select");
        }
        this.requestUpdate();
      },
      onNoteTextChange: (text) => {
        this.annotations.noteText = text;
      },
      onUndo: () => this.emitMutation(this.annotations.undo(this.engine)),
      onRedo: () => this.emitMutation(this.annotations.redo(this.engine)),
      onDeleteAnnotation: () => this.emitMutation(this.annotations.removeSelected(this.engine)),
      onApplyRedactions: () => void this.applyRedactions().catch(() => undefined),
      onExportXfdf: () => void this.handleXfdfExport(),
      onImportXfdfClick: () => this.pickFile("#xfdf-picker"),
      onImportXfdfFile: (e) =>
        readSelectedTextFile(
          e,
          (xml) => this.importXfdf(xml),
          (err) => this.emitError(err),
        ),
      onSelectAnnotation: (id) => {
        this.annotations.selectAnnotation(id);
        this.requestUpdate();
      },
      onAnnotPointerStart: (p, pt) => this.handleAnnotPointerStart(p, pt),
      onAnnotPointerMove: (pt) => {
        if (this.annotations.moveDraft(pt, this.viewerState.rotation)) this.requestUpdate();
      },
      onAnnotPointerEnd: () => this.handleAnnotPointerEnd(),
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-viewer": VellumViewerElement;
  }
}
