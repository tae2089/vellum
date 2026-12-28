import type { PageInfo, Rotation } from "@vellum/core";
import { paintXlsxFrozenPane } from "../components/xlsx-frozen-pane.js";

export const MAX_CACHED_METADATA_PAGES = 64;
export const MAX_CACHED_THUMBS = 48;
export const TILED_RENDER_ZOOM_THRESHOLD = 2.5;

export function thumbnailScale(page: PageInfo, rotation: Rotation): number {
  // Apply the sidebar's 160px width cap to both dimensions before rendering.
  const viewWidth = rotation === 90 || rotation === 270 ? page.height : page.width;
  return Math.min(140 / page.width, 160 / viewWidth, 0.35);
}

/** Moves an existing key to the most-recently-used position in a JS Map. */
export function touchMapKey<K, V>(map: Map<K, V>, key: K): void {
  if (!map.has(key)) return;
  const val = map.get(key) as V;
  map.delete(key);
  map.set(key, val);
}

/** Evicts least-recently-used keys from `map` beyond `maxEntries`, skipping `protectedKeys`. */
export function pruneMetadataMap<V>(
  map: Map<number, V>,
  maxEntries: number,
  protectedKeys: Set<number>,
): void {
  if (map.size <= maxEntries) return;
  for (const key of map.keys()) {
    if (map.size <= maxEntries) break;
    if (protectedKeys.has(key)) continue;
    map.delete(key);
  }
}

/** Evicts least-recently-used thumbnail canvases beyond `maxEntries` and clears their buffers. */
export function pruneThumbMap(thumbs: Map<number, HTMLCanvasElement>, maxEntries: number): void {
  if (thumbs.size <= maxEntries) return;
  for (const [idx, canvas] of thumbs) {
    if (thumbs.size <= maxEntries) break;
    canvas.width = 0;
    canvas.height = 0;
    delete canvas.dataset.renderedPage;
    thumbs.delete(idx);
  }
}

/** Aborts and removes a single tracked AbortController if present. */
export function abortTracked(map: Map<number, AbortController>, key: number): void {
  const controller = map.get(key);
  if (!controller) return;
  controller.abort();
  map.delete(key);
}

/** Aborts and clears every AbortController in a map. */
export function abortAllTracked(map: Map<number, AbortController>): void {
  for (const controller of map.values()) {
    controller.abort();
  }
  map.clear();
}

/** Stores an entry in a metadata map, moves it to MRU position, and evicts stale entries. */
export function setBoundedMetadata<V>(
  map: Map<number, V>,
  pageIndex: number,
  value: V,
  maxEntries: number,
  protectedKeys: Set<number>,
): void {
  map.set(pageIndex, value);
  touchMapKey(map, pageIndex);
  pruneMetadataMap(map, maxEntries, protectedKeys);
}

/** Returns true only when zoom meets the tiling threshold AND the active adapter supports tiled rendering (#663). */
export function isTiledRenderActive(engine: {
  getState?: () => { zoom: number };
  supportsTiledRendering?: () => boolean;
  renderPageTiles?: unknown;
}): boolean {
  if ((engine.getState?.().zoom ?? 1) < TILED_RENDER_ZOOM_THRESHOLD) return false;
  return typeof engine.supportsTiledRendering === "function"
    ? engine.supportsTiledRendering()
    : typeof engine.renderPageTiles === "function";
}

/** Dispatches either high-zoom tiled rendering or standard full-page rendering. */
export async function renderSlotWithEngine(
  engine: {
    getState?: () => { zoom: number };
    renderPage: (
      pageIndex: number,
      canvas: HTMLCanvasElement,
      opts?: {
        priority?: "high" | "normal" | "low";
        signal?: AbortSignal;
        hideOverlayText?: boolean;
      },
    ) => Promise<void>;
    renderPageTiles?: (
      pageIndex: number,
      canvas: HTMLCanvasElement,
      viewport: { scrollLeft: number; scrollTop: number; width: number; height: number },
      opts?: {
        priority?: "high" | "normal" | "low";
        signal?: AbortSignal;
        hideOverlayText?: boolean;
      },
    ) => Promise<number>;
  },
  pageIndex: number,
  slot: HTMLElement,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
): Promise<void> {
  const bounds =
    isTiledRenderActive(engine) && typeof engine.renderPageTiles === "function"
      ? computeSlotViewportBounds(slot)
      : null;
  // The viewer lays its annotation layer over these bitmaps.
  const options = { priority: "high", signal, hideOverlayText: true } as const;
  if (bounds && typeof engine.renderPageTiles === "function") {
    await engine.renderPageTiles(pageIndex, canvas, bounds, options);
  } else {
    await engine.renderPage(pageIndex, canvas, options);
    if (!signal.aborted && slot.querySelector("[data-xlsx-frozen]"))
      paintXlsxFrozenPane(slot, canvas);
  }
}

function applySiblingFieldValue(
  other: import("@vellum/core").FormField,
  sourceType: import("@vellum/core").FormField["type"],
  value: string | boolean,
): void {
  if (sourceType === "radio") {
    if (value === true) other.checked = false;
  } else if (typeof value === "boolean") {
    other.checked = value;
  } else {
    other.value = value;
  }
}

/** Syncs radio groups and same-name fields across all cached pages. */
export function syncSiblingFormFieldsInMap(
  pageFormFields: Map<number, import("@vellum/core").FormField[]>,
  source: import("@vellum/core").FormField,
  value: string | boolean,
): void {
  if (!source.name) return;
  for (const list of pageFormFields.values()) {
    for (const other of list) {
      if (other !== source && other.name === source.name) {
        applySiblingFieldValue(other, source.type, value);
      }
    }
  }
}

/** Computes slot-relative viewport bounds for high-zoom tiled rendering. */
export function computeSlotViewportBounds(
  slot: HTMLElement,
): { scrollLeft: number; scrollTop: number; width: number; height: number } | null {
  const viewport = slot.closest?.(".viewport") as HTMLElement | null;
  if (!viewport) return null;
  const vpRect = viewport.getBoundingClientRect();
  const slotRect = slot.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0 || slotRect.width <= 0 || slotRect.height <= 0) {
    return null;
  }
  const scrollLeft = Math.max(0, vpRect.left - slotRect.left);
  const scrollTop = Math.max(0, vpRect.top - slotRect.top);
  const right = Math.min(slotRect.width, vpRect.right - slotRect.left);
  const bottom = Math.min(slotRect.height, vpRect.bottom - slotRect.top);
  const width = Math.max(1, right - scrollLeft);
  const height = Math.max(1, bottom - scrollTop);
  return { scrollLeft, scrollTop, width, height };
}

/** Computes a rounded viewport-bounds key for high-zoom tiled render caching (#634). */
export function computeTileBoundsKey(slot: HTMLElement): string | null {
  const b = computeSlotViewportBounds(slot);
  if (!b) return null;
  return `${Math.round(b.scrollLeft)}:${Math.round(b.scrollTop)}:${Math.round(b.width)}:${Math.round(b.height)}`;
}

/** Attaches a passive rAF-throttled scroll listener and returns a cleanup function (#634). */
export function attachTiledScrollListener(
  viewport: HTMLElement,
  onScrollTick: () => void,
): () => void {
  let rafId: number | null = null;
  const onScroll = () => {
    if (typeof requestAnimationFrame !== "function") {
      onScrollTick();
      return;
    }
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      onScrollTick();
    });
  };
  viewport.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    viewport.removeEventListener("scroll", onScroll);
  };
}

/** Fetches text, form fields, and links for a page and stores them in bounded caches. */
export async function fetchAndStorePageMetadata(
  pageIndex: number,
  engine: import("@vellum/core").VellumEngine,
  stores: {
    pageTexts: Map<number, import("@vellum/core").PageTextContent>;
    pageFormFields: Map<number, import("@vellum/core").FormField[]>;
    pageLinks: Map<number, import("@vellum/core").PageLink[]>;
  },
  visiblePages: Set<number>,
  isCurrentEpoch: () => boolean,
  onTextError?: (error: unknown) => void,
): Promise<boolean> {
  const [textRes, fieldsRes, linksRes] = await Promise.allSettled([
    engine.getPageText(pageIndex),
    engine.getFormFields(pageIndex),
    engine.getPageLinks(pageIndex),
  ]);
  if (!isCurrentEpoch()) return false;
  if (textRes.status === "rejected") onTextError?.(textRes.reason);
  let loadedAny = false;
  if (textRes.status === "fulfilled") {
    setBoundedMetadata(
      stores.pageTexts,
      pageIndex,
      textRes.value,
      MAX_CACHED_METADATA_PAGES,
      visiblePages,
    );
    loadedAny = true;
  }
  if (fieldsRes.status === "fulfilled") {
    setBoundedMetadata(
      stores.pageFormFields,
      pageIndex,
      fieldsRes.value,
      MAX_CACHED_METADATA_PAGES,
      visiblePages,
    );
    loadedAny = true;
  }
  if (linksRes.status === "fulfilled") {
    setBoundedMetadata(
      stores.pageLinks,
      pageIndex,
      linksRes.value,
      MAX_CACHED_METADATA_PAGES,
      visiblePages,
    );
    loadedAny = true;
  }
  return loadedAny;
}

/** Scrolls the virtualized thumbnail sidebar container to keep `pageNumber` in view. */
export function scrollThumbListToPage(
  root: DocumentFragment | HTMLElement,
  pageNumber: number,
  estimatedHeightPx: number,
): void {
  const thumb = root.querySelector<HTMLElement>(`.thumb-item[data-thumb-page="${pageNumber - 1}"]`);
  if (thumb) {
    thumb.scrollIntoView({ block: "nearest" });
    return;
  }
  const sidebarContent = root.querySelector<HTMLElement>(".sidebar-content");
  if (!sidebarContent) return;
  sidebarContent.scrollTop = Math.max(
    0,
    (pageNumber - 1) * estimatedHeightPx - sidebarContent.clientHeight / 2,
  );
}

/** Creates an IntersectionObserver for lazy thumbnail canvas rendering. */
export function createThumbObserver(
  sidebarContent: HTMLElement,
  canvases: HTMLCanvasElement[],
  onEnter: (canvas: HTMLCanvasElement) => void,
  onLeave: (pageIndex: number) => void,
): IntersectionObserver {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const canvas = entry.target as HTMLCanvasElement;
        if (!entry.isIntersecting) {
          const idx = Number(canvas.dataset.page);
          if (Number.isFinite(idx)) onLeave(idx);
          continue;
        }
        onEnter(canvas);
      }
    },
    { root: sidebarContent, rootMargin: "200px 0px" },
  );
  for (const canvas of canvases) observer.observe(canvas);
  return observer;
}

/** Computes the centered thumbnail page index for virtualized sidebar scrolling. */
export function computeThumbCenterPage(
  scrollTop: number,
  clientHeight: number,
  totalPages: number,
  estimatedHeightPx: number,
): number {
  return Math.max(
    1,
    Math.min(totalPages, Math.floor((scrollTop + clientHeight / 2) / estimatedHeightPx) + 1),
  );
}

/** Collects `.page-slot` elements intersecting the viewport expanded by `margin` px. */
export function getVisibleSlots(
  root: DocumentFragment | HTMLElement,
  margin = 400,
): Array<{ index: number; slot: HTMLElement }> {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  if (!viewport) return [];
  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.height <= 0) return [];
  const result: Array<{ index: number; slot: HTMLElement }> = [];
  for (const slot of root.querySelectorAll<HTMLElement>(".page-slot")) {
    const index = Number(slot.dataset.page);
    if (!Number.isFinite(index)) continue;
    const rect = slot.getBoundingClientRect();
    if (rect.bottom < vpRect.top - margin || rect.top > vpRect.bottom + margin) continue;
    result.push({ index, slot });
  }
  return result;
}

/** Checks if a thumbnail canvas already holds a valid rendered bitmap for `pageIndex`. */
export function isThumbCanvasCached(
  renderedThumbs: Map<number, HTMLCanvasElement>,
  pageIndex: number,
  canvas: HTMLCanvasElement,
): boolean {
  return (
    renderedThumbs.get(pageIndex) === canvas &&
    canvas.dataset.renderedPage === String(pageIndex) &&
    canvas.width > 0 &&
    canvas.height > 0
  );
}

export function shiftedThumbCenter(
  scrollTop: number,
  clientHeight: number,
  totalPages: number,
  height: number,
  previous: number | null,
) {
  const center = computeThumbCenterPage(scrollTop, clientHeight, totalPages, height);
  return previous !== null && Math.abs(center - previous) < 5 ? null : center;
}
