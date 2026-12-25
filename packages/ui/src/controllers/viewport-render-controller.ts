import type {
  DocumentInfo,
  FormField,
  PageLink,
  PageTextContent,
  Rotation,
  VellumEngine,
} from "@vellum/core";
import { DEFAULT_MAX_CACHED_PAGES, PageCacheController } from "./page-cache-controller.js";
import {
  abortAllTracked,
  abortTracked,
  MAX_CACHED_METADATA_PAGES,
  MAX_CACHED_THUMBS,
  pruneThumbMap,
  renderSlotWithEngine,
  setBoundedMetadata,
  syncSiblingFormFieldsInMap,
  touchMapKey,
} from "./viewport-cache-helpers.js";

const EAGER_THUMBNAIL_FALLBACK_COUNT = 12;
const THUMB_ESTIMATED_HEIGHT_PX = 160;
const THUMB_SHIFT_THRESHOLD = 5;

export class ViewportRenderController {
  private observer: IntersectionObserver | null = null;
  private thumbObserver: IntersectionObserver | null = null;
  private readonly pageCache = new PageCacheController(DEFAULT_MAX_CACHED_PAGES);
  private readonly inflightPages = new Map<number, HTMLCanvasElement>();
  private readonly pageAbortControllers = new Map<number, AbortController>();
  private readonly thumbAbortControllers = new Map<number, AbortController>();
  private readonly inflightTexts = new Set<number>();
  private readonly visiblePages = new Set<number>();
  private readonly renderedThumbs = new Map<number, HTMLCanvasElement>();
  private readonly inflightThumbs = new Set<number>();
  private renderEpoch = 0;
  private textEpoch = 0;
  private ignoreThumbScrollUntil = 0;
  thumbCenterPage: number | null = null;
  readonly pageTexts = new Map<number, PageTextContent>();
  readonly pageFormFields = new Map<number, FormField[]>();
  readonly pageLinks = new Map<number, PageLink[]>();

  setLimit(limit: number): void {
    this.pageCache.setLimit(limit, this.visiblePages);
  }

  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.thumbObserver?.disconnect();
    this.thumbObserver = null;
    abortAllTracked(this.pageAbortControllers);
    abortAllTracked(this.thumbAbortControllers);
  }

  clearPageCache(): void {
    this.renderEpoch += 1;
    abortAllTracked(this.pageAbortControllers);
    abortAllTracked(this.thumbAbortControllers);
    this.pageCache.clear();
    this.inflightPages.clear();
    this.visiblePages.clear();
    this.renderedThumbs.clear();
    this.inflightThumbs.clear();
  }

  clearTexts(): void {
    this.textEpoch += 1;
    this.pageTexts.clear();
    this.pageFormFields.clear();
    this.pageLinks.clear();
    this.inflightTexts.clear();
  }

  setThumbScroll(scrollTop: number, clientHeight: number, totalPages: number): boolean {
    if (totalPages <= 0 || Date.now() < this.ignoreThumbScrollUntil) return false;
    const center = Math.max(
      1,
      Math.min(
        totalPages,
        Math.floor((scrollTop + clientHeight / 2) / THUMB_ESTIMATED_HEIGHT_PX) + 1,
      ),
    );
    const prev = this.thumbCenterPage;
    if (prev !== null && Math.abs(center - prev) < THUMB_SHIFT_THRESHOLD) return false;
    this.thumbCenterPage = center;
    return true;
  }

  /** Syncs the virtualized thumbnail sidebar to `pageNumber` without triggering a scroll feedback loop (#406). */
  syncThumbListToPage(
    root: DocumentFragment | HTMLElement,
    doc: DocumentInfo | null,
    engine: VellumEngine,
    rotation: Rotation,
    pageNumber: number,
  ): void {
    this.thumbCenterPage = null;
    this.ignoreThumbScrollUntil = Date.now() + 180;
    const thumb = root.querySelector<HTMLElement>(
      `.thumb-item[data-thumb-page="${pageNumber - 1}"]`,
    );
    if (thumb) {
      thumb.scrollIntoView({ block: "nearest" });
    } else {
      const sidebarContent = root.querySelector<HTMLElement>(".sidebar-content");
      if (sidebarContent) {
        const targetTop = Math.max(
          0,
          (pageNumber - 1) * THUMB_ESTIMATED_HEIGHT_PX - sidebarContent.clientHeight / 2,
        );
        sidebarContent.scrollTop = targetTop;
      }
    }
    if (doc) void this.renderThumbnails(root, doc, engine, rotation);
  }

  reset(): void {
    this.thumbCenterPage = null;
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
            abortTracked(this.pageAbortControllers, idx);
            this.pageCache.prune(this.visiblePages);
            continue;
          }
          this.visiblePages.add(idx);
          if (this.isSlotCached(idx, el)) {
            this.pageCache.touch(idx);
          } else {
            this.pageCache.remove(idx);
            void this.renderVisiblePage(idx, el, engine, onTextLoaded);
          }
        }
      },
      { root: viewport, rootMargin: "400px 0px" },
    );
    root.querySelectorAll<HTMLElement>(".page-slot").forEach((slot) => {
      this.observer?.observe(slot);
    });
    this.renderVisibleSlots(root, engine, onTextLoaded);
  }

  /** Immediately renders any `.page-slot` intersecting the viewport (±400px) that lacks a cached canvas (#405). */
  renderVisibleSlots(
    root: DocumentFragment | HTMLElement,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): void {
    const viewport = root.querySelector<HTMLElement>(".viewport");
    if (!viewport) return;
    const vpRect = viewport.getBoundingClientRect();
    if (vpRect.height <= 0) return;
    const margin = 400;
    const slots = root.querySelectorAll<HTMLElement>(".page-slot");
    for (const slot of slots) {
      const idx = Number(slot.dataset.page);
      if (!Number.isFinite(idx)) continue;
      const rect = slot.getBoundingClientRect();
      if (rect.bottom < vpRect.top - margin || rect.top > vpRect.bottom + margin) continue;
      this.visiblePages.add(idx);
      if (this.isSlotCached(idx, slot)) {
        this.pageCache.touch(idx);
      } else {
        this.pageCache.remove(idx);
        void this.renderVisiblePage(idx, slot, engine, onTextLoaded);
      }
    }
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
    if (this.isSlotCached(pageIndex, slot)) {
      this.pageCache.touch(pageIndex);
      return;
    }
    this.pageCache.remove(pageIndex);
    void this.renderVisiblePage(pageIndex, slot, engine, onTextLoaded);
  }

  private isSlotCached(pageIndex: number, slot: HTMLElement): boolean {
    if (!this.pageCache.has(pageIndex)) return false;
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return false;
    return this.pageCache.get(pageIndex) === canvas && canvas.width > 0 && canvas.height > 0;
  }

  private async renderVisiblePage(
    pageIndex: number,
    slot: HTMLElement,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): Promise<void> {
    if (this.isSlotCached(pageIndex, slot)) return;
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return;
    if (this.inflightPages.get(pageIndex) === canvas) return;
    const epoch = this.renderEpoch;
    abortTracked(this.pageAbortControllers, pageIndex);
    const controller = new AbortController();
    this.pageAbortControllers.set(pageIndex, controller);
    this.inflightPages.set(pageIndex, canvas);
    try {
      await renderSlotWithEngine(engine, pageIndex, slot, canvas, controller.signal);
      if (controller.signal.aborted || epoch !== this.renderEpoch) return;
      if (this.inflightPages.get(pageIndex) !== canvas) return;
      this.pageCache.markRendered(pageIndex, canvas, this.visiblePages);
      void this.loadPageText(pageIndex, engine, onTextLoaded);
    } catch {
      if (
        !controller.signal.aborted &&
        epoch === this.renderEpoch &&
        this.inflightPages.get(pageIndex) === canvas
      ) {
        this.pageCache.remove(pageIndex);
      }
    } finally {
      if (this.pageAbortControllers.get(pageIndex) === controller) {
        this.pageAbortControllers.delete(pageIndex);
      }
      if (epoch === this.renderEpoch && this.inflightPages.get(pageIndex) === canvas) {
        this.inflightPages.delete(pageIndex);
      }
    }
  }

  private async loadPageText(
    pageIndex: number,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): Promise<void> {
    if (this.pageTexts.has(pageIndex) || this.inflightTexts.has(pageIndex)) return;
    const epoch = this.textEpoch;
    this.inflightTexts.add(pageIndex);
    try {
      const [textRes, fieldsRes, linksRes] = await Promise.allSettled([
        engine.getPageText(pageIndex),
        engine.getFormFields(pageIndex),
        engine.getPageLinks(pageIndex),
      ]);
      if (epoch !== this.textEpoch) return;
      let loadedAny = false;
      const cap = MAX_CACHED_METADATA_PAGES;
      if (textRes.status === "fulfilled") {
        setBoundedMetadata(this.pageTexts, pageIndex, textRes.value, cap, this.visiblePages);
        loadedAny = true;
      }
      if (fieldsRes.status === "fulfilled") {
        setBoundedMetadata(this.pageFormFields, pageIndex, fieldsRes.value, cap, this.visiblePages);
        loadedAny = true;
      }
      if (linksRes.status === "fulfilled") {
        setBoundedMetadata(this.pageLinks, pageIndex, linksRes.value, cap, this.visiblePages);
        loadedAny = true;
      }
      if (loadedAny) onTextLoaded();
    } finally {
      if (epoch === this.textEpoch) this.inflightTexts.delete(pageIndex);
    }
  }

  updateFormField(
    pageIndex: number,
    annotIndex: number,
    value: string | boolean,
    engine: VellumEngine,
    onError: (err: unknown) => void,
    onUpdated?: () => void,
  ): void {
    const field = this.pageFormFields.get(pageIndex)?.find((f) => f.annotIndex === annotIndex);
    if (field) {
      if (typeof value === "boolean") field.checked = value;
      else field.value = value;
      syncSiblingFormFieldsInMap(this.pageFormFields, field, value);
      onUpdated?.();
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
    if (!page || this.inflightThumbs.has(idx)) return;
    if (
      this.renderedThumbs.get(idx) === canvas &&
      canvas.dataset.renderedPage === String(idx) &&
      canvas.width > 0 &&
      canvas.height > 0
    ) {
      touchMapKey(this.renderedThumbs, idx);
      return;
    }
    const epoch = this.renderEpoch;
    abortTracked(this.thumbAbortControllers, idx);
    const controller = new AbortController();
    this.thumbAbortControllers.set(idx, controller);
    this.inflightThumbs.add(idx);
    try {
      await engine.renderPage(idx, canvas, {
        scale: Math.min(140 / page.width, 0.35),
        rotation,
        devicePixelRatio: 1,
        priority: "low",
        signal: controller.signal,
      });
      if (!controller.signal.aborted && epoch === this.renderEpoch) {
        canvas.dataset.renderedPage = String(idx);
        this.renderedThumbs.set(idx, canvas);
        pruneThumbMap(this.renderedThumbs, MAX_CACHED_THUMBS);
      }
    } catch {
      // Ignore individual thumbnail failures
    } finally {
      if (this.thumbAbortControllers.get(idx) === controller) {
        this.thumbAbortControllers.delete(idx);
      }
      if (epoch === this.renderEpoch) {
        this.inflightThumbs.delete(idx);
      }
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
          const canvas = entry.target as HTMLCanvasElement;
          const idx = Number(canvas.dataset.page);
          if (!entry.isIntersecting) {
            if (Number.isFinite(idx)) abortTracked(this.thumbAbortControllers, idx);
            continue;
          }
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
