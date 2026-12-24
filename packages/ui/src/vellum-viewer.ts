import {
  type AnnotationPoint,
  type DocumentSource,
  getMessages,
  type PageTextContent,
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
  DEFAULT_MAX_CACHED_PAGES,
  PageCacheController,
} from "./controllers/page-cache-controller.js";
import { SearchController } from "./controllers/search-controller.js";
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

  private engine!: VellumEngine;
  private unsubscribe: (() => void) | null = null;
  private observer: IntersectionObserver | null = null;
  private readonly pageCache = new PageCacheController(DEFAULT_MAX_CACHED_PAGES);
  private readonly inflightPages = new Set<number>();
  private readonly pageTexts = new Map<number, PageTextContent>();
  private readonly inflightTexts = new Set<number>();
  private readonly search = new SearchController();
  private readonly annotations = new AnnotationController();

  connectedCallback(): void {
    super.connectedCallback();
    this.pageCache.setLimit(this.maxCachedPages);
    this.engine = new VellumEngine({ assetsPath: this.assetsPath, locale: this.locale });
    this.unsubscribe = this.engine.subscribe((next) => {
      this.viewerState = next;
    });
    if (this.src) void this.loadDocument(this.src);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
    this.resetCaches();
    this.unsubscribe?.();
    this.engine?.dispose();
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("maxCachedPages")) this.pageCache.setLimit(this.maxCachedPages);
    if (changed.has("src") && this.src) void this.loadDocument(this.src);
    if (changed.has("viewerState")) this.setupVirtualObserver();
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

  async loadDocument(source: DocumentSource): Promise<void> {
    this.resetCaches();
    try {
      const doc = await this.engine.load(source);
      this.dispatchEvent(
        new CustomEvent("document-load", { detail: doc, bubbles: true, composed: true }),
      );
      await this.updateComplete;
      this.setupVirtualObserver(true);
      void this.renderThumbnails();
      void this.annotations.syncFromEngine(this.engine).then(() => this.requestUpdate());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.dispatchEvent(
        new CustomEvent("viewer-error", { detail: { message }, bubbles: true, composed: true }),
      );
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

  private resetCaches(): void {
    this.clearPageCache();
    this.pageTexts.clear();
    this.inflightTexts.clear();
    this.search.clear();
    this.annotations.reset();
  }

  private clearPageCache(): void {
    this.pageCache.clear();
    this.inflightPages.clear();
  }

  private setupVirtualObserver(forceRerender = false): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    if (!viewport || !this.viewerState?.document) return;
    if (forceRerender) this.clearPageCache();
    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const idx = Number(el.dataset.page);
          if (!Number.isFinite(idx) || !entry.isIntersecting) continue;
          if (this.pageCache.has(idx)) this.pageCache.touch(idx);
          else void this.renderVisiblePage(idx, el);
        }
      },
      { root: viewport, rootMargin: "400px 0px" },
    );
    this.renderRoot.querySelectorAll<HTMLElement>(".page-slot").forEach((slot) => {
      this.observer?.observe(slot);
    });
  }

  private async renderVisiblePage(pageIndex: number, slot: HTMLElement): Promise<void> {
    if (this.pageCache.has(pageIndex) || this.inflightPages.has(pageIndex)) return;
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return;
    this.inflightPages.add(pageIndex);
    try {
      await this.engine.renderPage(pageIndex, canvas);
      this.pageCache.markRendered(pageIndex, canvas);
      void this.loadPageText(pageIndex);
    } catch {
      this.pageCache.remove(pageIndex);
    } finally {
      this.inflightPages.delete(pageIndex);
    }
  }

  private async loadPageText(pageIndex: number): Promise<void> {
    if (this.pageTexts.has(pageIndex) || this.inflightTexts.has(pageIndex)) return;
    this.inflightTexts.add(pageIndex);
    try {
      this.pageTexts.set(pageIndex, await this.engine.getPageText(pageIndex));
      this.requestUpdate();
    } catch {
      // Ignore individual text extraction failures
    } finally {
      this.inflightTexts.delete(pageIndex);
    }
  }

  private async renderThumbnails(): Promise<void> {
    const doc = this.viewerState?.document;
    if (!doc) return;
    for (const canvas of this.renderRoot.querySelectorAll<HTMLCanvasElement>(".thumb-canvas")) {
      const idx = Number(canvas.dataset.page);
      const page = doc.pages[idx];
      if (!page) continue;
      const thumbScale = Math.min(140 / page.width, 0.35);
      try {
        await this.engine.renderPage(idx, canvas, {
          scale: thumbScale,
          rotation: this.viewerState.rotation,
          devicePixelRatio: 1,
        });
      } catch {
        // Ignore individual thumbnail failures
      }
    }
  }

  private async runSearch(): Promise<void> {
    const query = this.search.query.trim();
    if (!query) {
      this.search.clear();
      this.requestUpdate();
      return;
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
    this.clearPageCache();
    void this.updateComplete.then(() => {
      this.setupVirtualObserver(true);
      void this.renderThumbnails();
    });
  }

  private handleFitWidth(): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    const firstPage = this.viewerState?.document?.pages[0];
    if (!viewport || !firstPage) return;
    const swapped = this.viewerState.rotation === 90 || this.viewerState.rotation === 270;
    const baseWidth = swapped ? firstPage.height : firstPage.width;
    this.engine.setZoom(Math.max(200, viewport.clientWidth - 64) / baseWidth);
    this.triggerRerender();
  }

  private handleFileInput(e: Event): void {
    const input = e.target as HTMLInputElement;
    if (input.files?.[0]) void this.loadDocument(input.files[0]);
    input.value = "";
  }

  private async handleXfdfExport(): Promise<void> {
    const xfdf = await this.exportXfdf();
    this.dispatchEvent(
      new CustomEvent("vellum-xfdf-export", { detail: { xfdf }, bubbles: true, composed: true }),
    );
    const url = URL.createObjectURL(new Blob([xfdf], { type: "application/vnd.adobe.xfdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "annotations.xfdf";
    link.click();
    URL.revokeObjectURL(url);
  }

  private async handleXfdfImport(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      await this.importXfdf(await file.text());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.dispatchEvent(
        new CustomEvent("viewer-error", { detail: { message }, bubbles: true, composed: true }),
      );
    }
  }

  private handleAnnotPointerStart(pageIndex: number, point: AnnotationPoint): void {
    const fallback = getMessages(this.locale).ui.note;
    const immediate = this.annotations.startDraft(
      pageIndex,
      point,
      this.viewerState.rotation,
      fallback,
    );
    if (immediate) this.emitMutation(this.annotations.addAnnotation(this.engine, immediate));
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

  render() {
    return renderViewerShell({
      viewerState: this.viewerState,
      messages: getMessages(this.locale).ui,
      sidebarOpen: this.sidebarOpen,
      sidebarTab: this.sidebarTab,
      searchOpen: this.searchOpen,
      theme: this.theme,
      pageTexts: this.pageTexts,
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
      onOpenFileClick: () =>
        this.renderRoot.querySelector<HTMLInputElement>("#file-picker")?.click(),
      onFileInputChange: (e) => this.handleFileInput(e),
      onDropFile: (file) => void this.loadDocument(file),
      onGoToPage: (p) => this.goToPage(p),
      onZoomChange: (d) => {
        this.engine.setZoom(this.viewerState.zoom + d);
        this.triggerRerender();
      },
      onFitWidth: () => this.handleFitWidth(),
      onRotate: () => {
        this.engine.rotateClockwise();
        this.triggerRerender();
      },
      onPrint: () => window.print(),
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
        this.annotations.setTool(tool);
        this.requestUpdate();
      },
      onNoteTextChange: (text) => {
        this.annotations.noteText = text;
      },
      onUndo: () => this.emitMutation(this.annotations.undo(this.engine)),
      onRedo: () => this.emitMutation(this.annotations.redo(this.engine)),
      onDeleteAnnotation: () => this.emitMutation(this.annotations.removeSelected(this.engine)),
      onExportXfdf: () => void this.handleXfdfExport(),
      onImportXfdfClick: () =>
        this.renderRoot.querySelector<HTMLInputElement>("#xfdf-picker")?.click(),
      onImportXfdfFile: (e) => void this.handleXfdfImport(e),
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
