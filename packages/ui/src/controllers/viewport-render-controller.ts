import type {
  DocumentInfo,
  FormField,
  PageLink,
  PageTextContent,
  Rotation,
  VellumEngine,
} from "@vellum/core";
import { DEFAULT_MAX_CACHED_PAGES, PageCacheController } from "./page-cache-controller.js";

const EAGER_THUMBNAIL_FALLBACK_COUNT = 12;

export class ViewportRenderController {
  private observer: IntersectionObserver | null = null;
  private thumbObserver: IntersectionObserver | null = null;
  private readonly pageCache = new PageCacheController(DEFAULT_MAX_CACHED_PAGES);
  private readonly inflightPages = new Set<number>();
  private readonly inflightTexts = new Set<number>();
  private readonly visiblePages = new Set<number>();
  private readonly renderedThumbs = new Set<number>();
  private readonly inflightThumbs = new Set<number>();
  readonly pageTexts = new Map<number, PageTextContent>();
  readonly pageFormFields = new Map<number, FormField[]>();
  readonly pageLinks = new Map<number, PageLink[]>();

  setLimit(limit: number): void {
    this.pageCache.setLimit(limit);
  }

  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.thumbObserver?.disconnect();
    this.thumbObserver = null;
  }

  clearPageCache(): void {
    this.pageCache.clear();
    this.inflightPages.clear();
    this.visiblePages.clear();
    this.renderedThumbs.clear();
    this.inflightThumbs.clear();
  }

  clearTexts(): void {
    this.pageTexts.clear();
    this.pageFormFields.clear();
    this.pageLinks.clear();
    this.inflightTexts.clear();
  }

  reset(): void {
    this.clearPageCache();
    this.clearTexts();
  }

  setupObserver(
    root: DocumentFragment | HTMLElement,
    doc: DocumentInfo | null,
    engine: VellumEngine,
    onTextLoaded: () => void,
    forceRerender = false,
  ): void {
    const viewport = root.querySelector<HTMLElement>(".viewport");
    if (!viewport || !doc) return;
    if (forceRerender) this.clearPageCache();
    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const idx = Number(el.dataset.page);
          if (!Number.isFinite(idx)) continue;
          if (!entry.isIntersecting) {
            this.visiblePages.delete(idx);
            continue;
          }
          this.visiblePages.add(idx);
          if (this.pageCache.has(idx)) {
            this.pageCache.touch(idx);
          } else {
            void this.renderVisiblePage(idx, el, engine, onTextLoaded);
          }
        }
      },
      { root: viewport, rootMargin: "400px 0px" },
    );
    root.querySelectorAll<HTMLElement>(".page-slot").forEach((slot) => {
      this.observer?.observe(slot);
    });
  }

  renderPageNow(
    root: DocumentFragment | HTMLElement,
    pageIndex: number,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): void {
    if (!Number.isFinite(pageIndex) || pageIndex < 0) return;
    const slot = root.querySelector<HTMLElement>(`.page-slot[data-page="${pageIndex}"]`);
    if (!slot) return;
    this.visiblePages.add(pageIndex);
    if (this.pageCache.has(pageIndex)) {
      this.pageCache.touch(pageIndex);
      return;
    }
    void this.renderVisiblePage(pageIndex, slot, engine, onTextLoaded);
  }

  private async renderVisiblePage(
    pageIndex: number,
    slot: HTMLElement,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): Promise<void> {
    if (this.pageCache.has(pageIndex) || this.inflightPages.has(pageIndex)) return;
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return;
    this.inflightPages.add(pageIndex);
    try {
      await engine.renderPage(pageIndex, canvas);
      this.pageCache.markRendered(pageIndex, canvas);
      void this.loadPageText(pageIndex, engine, onTextLoaded);
    } catch {
      this.pageCache.remove(pageIndex);
    } finally {
      this.inflightPages.delete(pageIndex);
    }
  }

  private async loadPageText(
    pageIndex: number,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): Promise<void> {
    if (this.pageTexts.has(pageIndex) || this.inflightTexts.has(pageIndex)) return;
    this.inflightTexts.add(pageIndex);
    try {
      const [text, fields, links] = await Promise.all([
        engine.getPageText(pageIndex),
        engine.getFormFields(pageIndex),
        engine.getPageLinks(pageIndex),
      ]);
      this.pageTexts.set(pageIndex, text);
      this.pageFormFields.set(pageIndex, fields);
      this.pageLinks.set(pageIndex, links);
      onTextLoaded();
    } catch {
      // Ignore individual text extraction failures
    } finally {
      this.inflightTexts.delete(pageIndex);
    }
  }

  updateFormField(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
    engine: VellumEngine,
    onError: (err: unknown) => void,
  ): void {
    const field = this.pageFormFields.get(pageIndex)?.find((f) => f.annotIndex === annotIndex);
    if (field) {
      if (typeof value === "boolean") field.checked = value;
      else field.value = value;
    }
    void engine.setFormFieldValue(pageIndex, annotIndex, value).catch(onError);
  }

  private async renderSingleThumbnail(
    canvas: HTMLCanvasElement,
    doc: DocumentInfo,
    engine: VellumEngine,
    rotation: Rotation,
  ): Promise<void> {
    const idx = Number(canvas.dataset.page);
    const page = doc.pages[idx];
    if (!page || this.renderedThumbs.has(idx) || this.inflightThumbs.has(idx)) return;
    this.inflightThumbs.add(idx);
    try {
      await engine.renderPage(idx, canvas, {
        scale: Math.min(140 / page.width, 0.35),
        rotation,
        devicePixelRatio: 1,
      });
      this.renderedThumbs.add(idx);
    } catch {
      // Ignore individual thumbnail failures
    } finally {
      this.inflightThumbs.delete(idx);
    }
  }

  async renderThumbnails(
    root: DocumentFragment | HTMLElement,
    doc: DocumentInfo | null,
    engine: VellumEngine,
    rotation: Rotation,
  ): Promise<void> {
    this.thumbObserver?.disconnect();
    this.thumbObserver = null;
    if (!doc) return;
    const canvases = Array.from(root.querySelectorAll<HTMLCanvasElement>(".thumb-canvas"));
    const sidebarContent = root.querySelector<HTMLElement>(".sidebar-content");
    if (!sidebarContent || typeof IntersectionObserver === "undefined") {
      for (const canvas of canvases.slice(0, EAGER_THUMBNAIL_FALLBACK_COUNT)) {
        await this.renderSingleThumbnail(canvas, doc, engine, rotation);
      }
      return;
    }
    this.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const canvas = entry.target as HTMLCanvasElement;
          void this.renderSingleThumbnail(canvas, doc, engine, rotation);
        }
      },
      { root: sidebarContent, rootMargin: "200px 0px" },
    );
    for (const canvas of canvases) {
      this.thumbObserver.observe(canvas);
    }
  }
}
