import type {
  DocumentInfo,
  FormField,
  PageLink,
  PageTextContent,
  Rotation,
  VellumEngine,
  VellumLocale,
} from "@vellum-sdk/core";
import { DEFAULT_MAX_CACHED_PAGES, PageCacheController } from "./page-cache-controller.js";
import {
  abortAllTracked,
  abortTracked,
  attachTiledScrollListener,
  computeThumbCenterPage,
  computeTileBoundsKey,
  createThumbObserver,
  fetchAndStorePageMetadata,
  getVisibleSlots,
  isTiledRenderActive,
  renderSlotWithEngine,
  scrollThumbListToPage,
  syncSiblingFormFieldsInMap,
} from "./viewport-cache-helpers.js";
import { type RenderHost, ViewportInterruption } from "./viewport-interruption.js";
import {
  attachThumbScrollEndGuard,
  readThumbListMetrics,
  thumbnailOffsets,
} from "./viewport-thumb-heights.js";
import { renderSingleThumbnailItem } from "./viewport-thumb-loader.js";

const EAGER_THUMBNAIL_FALLBACK_COUNT = 12;
export class ViewportRenderController {
  private observer: IntersectionObserver | null = null;
  private thumbObserver: IntersectionObserver | null = null;
  private readonly pageCache = new PageCacheController(DEFAULT_MAX_CACHED_PAGES);
  private readonly renderedTileBounds = new Map<number, string>();
  private readonly inflightTileBounds = new Map<number, string | null>();
  private detachTileScroll: (() => void) | null = null;
  private readonly inflightPages = new Map<number, HTMLCanvasElement>();
  private readonly pageAbortControllers = new Map<number, AbortController>();
  private readonly thumbAbortControllers = new Map<number, AbortController>();
  private readonly inflightTexts = new Set<number>();
  private readonly visiblePages = new Set<number>();
  private readonly renderedThumbs = new Map<number, HTMLCanvasElement>();
  private readonly inflightThumbs = new Map<number, HTMLCanvasElement>();
  private renderEpoch = 0;
  private textEpoch = 0;
  private ignoreThumbScroll = false;
  private clearThumbScrollGuard: (() => void) | null = null;
  thumbCenterPage: number | null = null;
  locale?: VellumLocale;
  readonly pageTexts = new Map<number, PageTextContent>();
  readonly pageFormFields = new Map<number, FormField[]>();
  readonly pageLinks = new Map<number, PageLink[]>();

  readonly interruption: ViewportInterruption;
  constructor(host?: RenderHost) {
    this.interruption = new ViewportInterruption(host);
  }

  get cacheRevision(): number {
    return this.renderEpoch;
  }

  setLimit(limit: number, memoryBudgetBytes?: number): void {
    this.pageCache.setLimit(limit, this.visiblePages);
    this.pageCache.setMemoryBudget(memoryBudgetBytes, this.visiblePages);
  }

  private clearThumbGuard(): void {
    this.clearThumbScrollGuard?.();
    this.clearThumbScrollGuard = null;
    this.ignoreThumbScroll = false;
  }

  disconnect(): void {
    this.clearThumbGuard();
    this.detachTileScroll?.();
    this.detachTileScroll = null;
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
    this.renderedTileBounds.clear();
    this.inflightTileBounds.clear();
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

  setThumbScroll(sidebar: HTMLElement, doc: DocumentInfo | null, rotation: Rotation): boolean {
    if (!doc?.pages.length || this.ignoreThumbScroll) return false;
    const metrics = readThumbListMetrics(sidebar);
    const center = computeThumbCenterPage(
      sidebar.scrollTop,
      sidebar.clientHeight,
      thumbnailOffsets(doc.pages, rotation),
      metrics,
    );
    if (this.thumbCenterPage !== null && Math.abs(center - this.thumbCenterPage) < 5) return false;
    this.thumbCenterPage = center;
    return true;
  }

  /** Syncs the virtualized thumbnail sidebar to `pageNumber` using `scrollend` + bounded fallback (#406, #4077). */
  syncThumbListToPage(
    root: DocumentFragment | HTMLElement,
    doc: DocumentInfo | null,
    engine: VellumEngine,
    rotation: Rotation,
    pageNumber: number,
  ): void {
    this.thumbCenterPage = null;
    this.clearThumbGuard();
    this.ignoreThumbScroll = true;
    const sidebar = root.querySelector<HTMLElement>(".sidebar-content");
    this.clearThumbScrollGuard = attachThumbScrollEndGuard(sidebar, () => this.clearThumbGuard());
    scrollThumbListToPage(root, pageNumber, thumbnailOffsets(doc?.pages ?? [], rotation));
    if (doc) void this.renderThumbnails(root, doc, engine, rotation);
  }

  reset(): void {
    this.clearThumbGuard();
    this.interruption.reset();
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
          this.renderOrTouchSlot(idx, el, isTiledRenderActive(engine), engine, onTextLoaded);
        }
      },
      { root: viewport, rootMargin: "400px 0px" },
    );
    this.detachTileScroll?.();
    this.detachTileScroll = attachTiledScrollListener(viewport, () => {
      if (isTiledRenderActive(engine)) {
        this.renderVisibleSlots(root, engine, onTextLoaded);
      }
    });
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
    const useTiles = isTiledRenderActive(engine);
    for (const { index, slot } of getVisibleSlots(root)) {
      this.renderOrTouchSlot(index, slot, useTiles, engine, onTextLoaded);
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
    if (slot)
      this.renderOrTouchSlot(pageIndex, slot, isTiledRenderActive(engine), engine, onTextLoaded);
  }

  private renderOrTouchSlot(
    pageIndex: number,
    slot: HTMLElement,
    useTiles: boolean,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): void {
    this.visiblePages.add(pageIndex);
    if (this.isSlotCached(pageIndex, slot, useTiles)) {
      this.pageCache.touch(pageIndex);
    } else {
      this.pageCache.remove(pageIndex);
      void this.renderVisiblePage(pageIndex, slot, engine, onTextLoaded);
    }
  }

  private isSlotCached(pageIndex: number, slot: HTMLElement, useTiles = false): boolean {
    if (!this.pageCache.has(pageIndex)) return false;
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) return false;
    if (this.pageCache.get(pageIndex) !== canvas || canvas.width <= 0 || canvas.height <= 0) {
      return false;
    }
    if (useTiles) {
      const boundsKey = computeTileBoundsKey(slot);
      return boundsKey !== null && this.renderedTileBounds.get(pageIndex) === boundsKey;
    }
    return true;
  }

  private async renderVisiblePage(
    pageIndex: number,
    slot: HTMLElement,
    engine: VellumEngine,
    onTextLoaded: () => void,
  ): Promise<void> {
    const useTiles = isTiledRenderActive(engine);
    const canvas = slot.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas || this.isSlotCached(pageIndex, slot, useTiles)) return;
    const boundsKey = useTiles ? computeTileBoundsKey(slot) : null;
    const sameTarget = this.inflightPages.get(pageIndex) === canvas;
    if (sameTarget && (!useTiles || this.inflightTileBounds.get(pageIndex) === boundsKey)) return;
    const epoch = this.renderEpoch;
    const report = this.interruption.forDocument(engine);
    abortTracked(this.pageAbortControllers, pageIndex);
    const controller = new AbortController();
    this.pageAbortControllers.set(pageIndex, controller);
    this.inflightPages.set(pageIndex, canvas);
    this.inflightTileBounds.set(pageIndex, boundsKey);
    try {
      await renderSlotWithEngine(engine, pageIndex, slot, canvas, controller.signal, this.locale);
      if (controller.signal.aborted || epoch !== this.renderEpoch) return;
      if (this.inflightPages.get(pageIndex) !== canvas) return;
      if (boundsKey !== null) this.renderedTileBounds.set(pageIndex, boundsKey);
      else this.renderedTileBounds.delete(pageIndex);
      this.pageCache.markRendered(pageIndex, canvas, this.visiblePages);
      void this.loadPageText(pageIndex, engine, onTextLoaded);
    } catch (error) {
      if (
        !controller.signal.aborted &&
        epoch === this.renderEpoch &&
        this.inflightPages.get(pageIndex) === canvas
      ) {
        this.pageCache.remove(pageIndex);
        this.renderedTileBounds.delete(pageIndex);
        report(error);
      }
    } finally {
      this.cleanupInflightPage(pageIndex, controller, canvas, epoch);
    }
  }

  private cleanupInflightPage(
    pageIndex: number,
    controller: AbortController,
    canvas: HTMLCanvasElement,
    epoch: number,
  ): void {
    if (this.pageAbortControllers.get(pageIndex) === controller) {
      this.pageAbortControllers.delete(pageIndex);
    }
    if (epoch === this.renderEpoch && this.inflightPages.get(pageIndex) === canvas) {
      this.inflightPages.delete(pageIndex);
      this.inflightTileBounds.delete(pageIndex);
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
      const loaded = await fetchAndStorePageMetadata(
        pageIndex,
        engine,
        this,
        this.visiblePages,
        () => epoch === this.textEpoch,
        this.interruption.forDocument(engine),
      );
      if (loaded) onTextLoaded();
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

  private renderSingleThumbnail(
    canvas: HTMLCanvasElement,
    doc: DocumentInfo,
    engine: VellumEngine,
    rotation: Rotation,
  ): Promise<void> {
    return renderSingleThumbnailItem(
      {
        renderedThumbs: this.renderedThumbs,
        inflightThumbs: this.inflightThumbs,
        thumbAbortControllers: this.thumbAbortControllers,
        getEpoch: () => this.renderEpoch,
        locale: this.locale,
        interruption: this.interruption,
      },
      canvas,
      doc,
      engine,
      rotation,
    );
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
    if (sidebarContent) readThumbListMetrics(sidebarContent);
    if (!sidebarContent || typeof IntersectionObserver === "undefined") {
      for (const c of canvases.slice(0, EAGER_THUMBNAIL_FALLBACK_COUNT)) {
        await this.renderSingleThumbnail(c, doc, engine, rotation);
      }
      return;
    }
    this.thumbObserver = createThumbObserver(
      sidebarContent,
      canvases,
      (c) => void this.renderSingleThumbnail(c, doc, engine, rotation),
      (idx) => abortTracked(this.thumbAbortControllers, idx),
    );
  }
}
