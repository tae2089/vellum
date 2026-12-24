import { type DocumentSource, type PageInfo, VellumEngine, type ViewerState } from "@vellum/core";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { renderViewerSidebar, type SidebarTab } from "./components/viewer-sidebar.js";
import { renderViewerToolbar } from "./components/viewer-toolbar.js";
import { viewerStyles } from "./styles/viewer-styles.js";

export type ViewerTheme = "light" | "dark";

@customElement("vellum-viewer")
export class VellumViewerElement extends LitElement {
  static styles = viewerStyles;

  @property({ type: String, reflect: true })
  theme: ViewerTheme = "light";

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
  private renderedPages = new Set<number>();

  connectedCallback(): void {
    super.connectedCallback();
    this.engine = new VellumEngine({ assetsPath: this.assetsPath });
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
    this.unsubscribe?.();
    this.engine?.dispose();
  }

  protected updated(changed: Map<string, unknown>): void {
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
    this.renderedPages.clear();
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

  private setupVirtualObserver(forceRerender = false): void {
    const viewport = this.renderRoot.querySelector<HTMLElement>(".viewport");
    if (!viewport || !this.viewerState?.document) return;

    if (forceRerender) {
      this.renderedPages.clear();
    }

    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const idx = Number(el.dataset.page);
          if (!Number.isFinite(idx)) continue;
          if (entry.isIntersecting) {
            void this.renderVisiblePage(idx, el);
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
    if (this.renderedPages.has(pageIndex)) return;
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return;
    this.renderedPages.add(pageIndex);
    try {
      await this.engine.renderPage(pageIndex, canvas);
    } catch {
      this.renderedPages.delete(pageIndex);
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
    this.renderedPages.clear();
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

    if (st?.loading) {
      return html`<div class="empty-state">Loading document...</div>`;
    }
    if (st?.error) {
      return html`<div class="error-banner"><strong>Error:</strong> ${st.error}</div>`;
    }
    if (doc) {
      return doc.pages.map(
        (page) => html`
          <div class="page-slot" data-page=${page.pageIndex} style=${this.getPageBoxStyle(page)}>
            <canvas></canvas>
          </div>
        `,
      );
    }
    return html`
      <div class="empty-state">
        <strong>Vellum WebViewer</strong><br />
        Drop a PDF or image (PNG / JPG / WebP) here, or click <b>Open File</b>.
      </div>
    `;
  }

  render() {
    const st = this.viewerState;
    const doc = st?.document ?? null;

    return html`
      ${renderViewerToolbar({
        viewerState: st,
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
