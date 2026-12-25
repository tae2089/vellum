export const MAX_CACHED_METADATA_PAGES = 64;
export const MAX_CACHED_THUMBS = 48;
export const TILED_RENDER_ZOOM_THRESHOLD = 2.5;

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

/** Dispatches either high-zoom tiled rendering or standard full-page rendering. */
export async function renderSlotWithEngine(
  engine: {
    getState?: () => { zoom: number };
    renderPage: (
      pageIndex: number,
      canvas: HTMLCanvasElement,
      opts?: { priority?: "high" | "normal" | "low"; signal?: AbortSignal },
    ) => Promise<void>;
    renderPageTiles?: (
      pageIndex: number,
      canvas: HTMLCanvasElement,
      viewport: { scrollLeft: number; scrollTop: number; width: number; height: number },
      opts?: { priority?: "high" | "normal" | "low"; signal?: AbortSignal },
    ) => Promise<number>;
  },
  pageIndex: number,
  slot: HTMLElement,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
): Promise<void> {
  const zoom = engine.getState?.().zoom ?? 1;
  const bounds =
    zoom >= TILED_RENDER_ZOOM_THRESHOLD && typeof engine.renderPageTiles === "function"
      ? computeSlotViewportBounds(slot)
      : null;
  if (bounds && typeof engine.renderPageTiles === "function") {
    await engine.renderPageTiles(pageIndex, canvas, bounds, { priority: "high", signal });
  } else {
    await engine.renderPage(pageIndex, canvas, { priority: "high", signal });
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
