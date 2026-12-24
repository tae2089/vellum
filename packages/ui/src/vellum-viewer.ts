import {
  type DocumentSource,
  getMessages,
  type PageInfo,
  type PageTextContent,
  VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { renderTextLayer } from "./components/text-layer.js";
import { renderViewerSidebar, type SidebarTab } from "./components/viewer-sidebar.js";
import { renderViewerToolbar } from "./components/viewer-toolbar.js";
import {
  DEFAULT_MAX_CACHED_PAGES,
  PageCacheController,
} from "./controllers/page-cache-controller.js";
import { viewerStyles } from "./styles/viewer-styles.js";

export type ViewerTheme = "light" | "dark";

@customElement("vellum-viewer")
export class VellumViewerElement extends LitElement {
  static styles = viewerStyles;

  @property({ type: String, reflect: true })
  theme: ViewerTheme = "light";

  @property({ type: String })
  locale: VellumLocale = "en";

  @property({ type: Number, attribute: "max-cached-pages" })
  maxCachedPages = DEFAULT_MAX_CACHED_PAGES;

  @property({ type: String, attribute: "assets-path" })
  assetsPath = "/vellum-assets";

  @property({ type: String })
  src = "";

  @state()
  private viewerState!: ViewerState;

  @state()
  private sidebarOpen = true;

  @state()
  private sidebarTab: SidebarTab = "thumbnails";

  private engine!: VellumEngine;
  private unsubscribe: (() => void) | null = null;
  private observer: IntersectionObserver | null = null;
  private readonly pageCache = new PageCacheController(DEFAULT_MAX_CACHED_PAGES);
  private readonly inflightPages = new Set<number>();
  private readonly pageTexts = new Map<number, PageTextContent>();
  private readonly inflightTexts = new Set<number>();

  connectedCallback(): void {
    super.connectedCallback();
    this.pageCache.setLimit(this.maxCachedPages);
    this.engine = new VellumEngine({ assetsPath: this.assetsPath, locale: this.locale });
    this.unsubscribe = this.engine.subscribe((next) => {
      this.viewerState = next;
    });
    if (this.src) {
      void this.loadDocument(this.src);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
    this.pageCache.clear();
    this.inflightPages.clear();
    this.pageTexts.clear();
    this.inflightTexts.clear();
    this.unsubscribe?.();
    this.engine?.dispose();
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("maxCachedPages")) {
      this.pageCache.setLimit(this.maxCachedPages);
    }
    if (changed.has("src") && this.src) {
      void this.loadDocument(this.src);
    }
    if (changed.has("viewerState")) {
      this.setupVirtualObserver();
    }
  }

  getEngine(): VellumEngine {
    return this.engine;
  }

  async loadDocument(source: DocumentSource): Promise<void> {
    this.clearPageCache();
    this.pageTexts.clear();
    this.inflightTexts.clear();
    try {
      const doc = await this.engine.load(source);
      this.dispatchEvent(
        new CustomEvent("document-load", { detail: doc, bubbles: true, composed: true }),
      );
      await this.updateComplete;
      this.setupVirtualObserver(true);
      void this.renderThumbnails();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.dispatchEvent(
        new CustomEvent("viewer-error", { detail: { message }, bubbles: true, composed: true }),
      );
    }
  }

  goToPage(pageNumber: number): void {
    this.engine.setCurrentPage(pageNumber);
    const slot = this.renderRoot.querySelector<HTMLElement>(
      `.page-slot[data-page="${pageNumber - 1}"]`,
    );
    slot?.scrollIntoView({ behavior: "smooth", block: "start" });
    this.dispatchEvent(
      new CustomEvent("page-change", {
        detail: { page: this.viewerState.currentPage },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private clearPageCache(): void {
    this.pageCache.clear();
    this.inflightPages.clear();
  }

  private setupVirtualObserver(forceRerender = false): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    if (!viewport || !this.viewerState?.document) return;

    if (forceRerender) {
      this.clearPageCache();
    }

    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const idx = Number(el.dataset.page);
          if (!Number.isFinite(idx)) continue;
          if (entry.isIntersecting) {
            if (this.pageCache.has(idx)) {
              this.pageCache.touch(idx);
            } else {
              void this.renderVisiblePage(idx, el);
            }
          }
        }
      },
      { root: viewport, rootMargin: "400px 0px" },
    );

    const slots = this.renderRoot.querySelectorAll<HTMLElement>(".page-slot");
    slots.forEach((slot) => {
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
      const content = await this.engine.getPageText(pageIndex);
      this.pageTexts.set(pageIndex, content);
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
    const canvases = this.renderRoot.querySelectorAll<HTMLCanvasElement>(".thumb-canvas");
    for (const canvas of canvases) {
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

  private triggerRerender(): void {
    this.clearPageCache();
    void this.updateComplete.then(() => {
      this.setupVirtualObserver(true);
      void this.renderThumbnails();
    });
  }

  private handleZoom(delta: number): void {
    this.engine.setZoom(this.viewerState.zoom + delta);
    this.triggerRerender();
  }

  private handleFitWidth(): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    const firstPage = this.viewerState?.document?.pages[0];
    if (!viewport || !firstPage) return;
    const swapped = this.viewerState.rotation === 90 || this.viewerState.rotation === 270;
    const baseWidth = swapped ? firstPage.height : firstPage.width;
    const available = Math.max(200, viewport.clientWidth - 64);
    this.engine.setZoom(available / baseWidth);
    this.triggerRerender();
  }

  private handleRotate(): void {
    this.engine.rotateClockwise();
    this.triggerRerender();
  }

  private handleFileInput(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      void this.loadDocument(file);
    }
    input.value = "";
  }

  private handleDrop(e: DragEvent): void {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void this.loadDocument(file);
    }
  }

  private getPageBoxStyle(page: PageInfo): string {
    const swapped = this.viewerState.rotation === 90 || this.viewerState.rotation === 270;
    const w = Math.round((swapped ? page.height : page.width) * this.viewerState.zoom);
    const h = Math.round((swapped ? page.width : page.height) * this.viewerState.zoom);
    return `width:${w}px;height:${h}px;`;
  }

  private renderViewportContent() {
    const st = this.viewerState;
    const doc = st?.document;
    const messages = getMessages(this.locale).ui;

    if (st?.loading) {
      return html`<div class="empty-state">${messages.loadingDocument}</div>`;
    }
    if (st?.error) {
      return html`<div class="error-banner"><strong>Error:</strong> ${st.error}</div>`;
    }
    if (doc) {
      return doc.pages.map(
        (page) => html`
          <div class="page-slot" data-page=${page.pageIndex} style=${this.getPageBoxStyle(page)}>
            <canvas></canvas>
            ${renderTextLayer(this.pageTexts.get(page.pageIndex), st.zoom, st.rotation)}
          </div>
        `,
      );
    }
    return html`
      <div class="empty-state">
        <strong>Vellum WebViewer</strong><br />
        ${messages.emptyHint}
      </div>
    `;
  }

  render() {
    const st = this.viewerState;
    const doc = st?.document ?? null;
    const messages = getMessages(this.locale).ui;

    return html`
      ${renderViewerToolbar({
        viewerState: st,
        messages,
        sidebarOpen: this.sidebarOpen,
        theme: this.theme,
        onToggleSidebar: () => {
          this.sidebarOpen = !this.sidebarOpen;
        },
        onOpenFileClick: () => {
          this.renderRoot.querySelector<HTMLInputElement>("#file-picker")?.click();
        },
        onFileInputChange: (e) => this.handleFileInput(e),
        onGoToPage: (pageNumber) => this.goToPage(pageNumber),
        onZoomChange: (delta) => this.handleZoom(delta),
        onFitWidth: () => this.handleFitWidth(),
        onRotate: () => this.handleRotate(),
        onPrint: () => window.print(),
        onToggleTheme: () => {
          this.theme = this.theme === "light" ? "dark" : "light";
        },
      })}

      <div
        class="body"
        @dragover=${(e: DragEvent) => e.preventDefault()}
        @drop=${this.handleDrop}
      >
        ${
          this.sidebarOpen
            ? renderViewerSidebar({
                document: doc,
                messages,
                currentPage: st?.currentPage ?? 1,
                activeTab: this.sidebarTab,
                onSelectTab: (tab) => {
                  this.sidebarTab = tab;
                },
                onGoToPage: (pageNumber) => this.goToPage(pageNumber),
              })
            : nothing
        }

        <main class="viewport" part="viewport">${this.renderViewportContent()}</main>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-viewer": VellumViewerElement;
  }
}
