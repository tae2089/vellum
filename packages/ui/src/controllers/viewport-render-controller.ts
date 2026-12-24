import type {
  DocumentInfo,
  FormField,
  PageLink,
  PageTextContent,
  Rotation,
  VellumEngine,
} from "@vellum/core";
import { DEFAULT_MAX_CACHED_PAGES, PageCacheController } from "./page-cache-controller.js";

export class ViewportRenderController {
  private observer: IntersectionObserver | null = null;
  private readonly pageCache = new PageCacheController(DEFAULT_MAX_CACHED_PAGES);
  private readonly inflightPages = new Set<number>();
  private readonly inflightTexts = new Set<number>();
  readonly pageTexts = new Map<number, PageTextContent>();
  readonly pageFormFields = new Map<number, FormField[]>();
  readonly pageLinks = new Map<number, PageLink[]>();

  setLimit(limit: number): void {
    this.pageCache.setLimit(limit);
  }

  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  clearPageCache(): void {
    this.pageCache.clear();
    this.inflightPages.clear();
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
          if (!Number.isFinite(idx) || !entry.isIntersecting) continue;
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

  async renderThumbnails(
    root: DocumentFragment | HTMLElement,
    doc: DocumentInfo | null,
    engine: VellumEngine,
    rotation: Rotation,
  ): Promise<void> {
    if (!doc) return;
    for (const canvas of root.querySelectorAll<HTMLCanvasElement>(".thumb-canvas")) {
      const idx = Number(canvas.dataset.page);
      const page = doc.pages[idx];
      if (!page) continue;
      try {
        await engine.renderPage(idx, canvas, {
          scale: Math.min(140 / page.width, 0.35),
          rotation,
          devicePixelRatio: 1,
        });
      } catch {
        // Ignore individual thumbnail failures
      }
    }
  }
}
