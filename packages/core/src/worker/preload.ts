import { resolveSafeWasmBaseUrl } from "../url-policy.js";

export interface PreloadVellumOptions {
  assetsPath?: string;
  allowedAssetOrigins?: readonly string[];
  fetchImpl?: typeof fetch;
}

export interface PreloadVellumResult {
  wasmBaseUrl: string;
  /** All files fetched successfully for this base since the last reset. */
  prefetchedFiles: string[];
  /** True when this call reused a running batch or a fully successful result. */
  cached: boolean;
}

// Match pdfium-loader.ts and the binaries resolved by the two Emscripten modules.
const PRELOAD_FILES = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"] as const;

interface PreloadEntry {
  ready: Set<string>;
  pending?: Promise<string[]>;
}

const preloadCache = new Map<string, PreloadEntry>();

/** Clear SDK bookkeeping. In-flight calls still resolve and the browser HTTP cache is unchanged. */
export function resetPreloadVellumCache(): void {
  preloadCache.clear();
}

async function prefetchMissing(base: string, entry: PreloadEntry, fetchFn: typeof fetch) {
  const missing = PRELOAD_FILES.filter((file) => !entry.ready.has(file));
  await Promise.all(
    missing.map(async (file) => {
      try {
        const response = await fetchFn(`${base}/${file}`);
        if (!response.ok) return;
        // Headers alone do not establish that the complete asset arrived.
        await response.body?.pipeTo(new WritableStream());
        entry.ready.add(file);
      } catch {
        // Best effort. The next explicit preload retries only the missing files.
      }
    }),
  );
  // resetPreloadVellumCache may have detached this batch while it was running.
  entry.pending = undefined;
  if (!entry.ready.size && preloadCache.get(base) === entry) preloadCache.delete(base);
  return PRELOAD_FILES.filter((file) => entry.ready.has(file));
}

/**
 * Prefetches Vellum's Dual-WASM runtime files, sharing work per resolved URL.
 * Safe to call before mounting `<vellum-viewer>` to reduce time-to-first-page (#1038).
 */
export function preloadVellum(options: PreloadVellumOptions = {}): Promise<PreloadVellumResult> {
  const wasmBaseUrl = resolveSafeWasmBaseUrl(
    options.assetsPath ?? "/vellum-assets",
    options.allowedAssetOrigins,
  );
  const entry: PreloadEntry = preloadCache.get(wasmBaseUrl) ?? { ready: new Set() };
  const cached = !!entry.pending || entry.ready.size === PRELOAD_FILES.length;
  if (!cached) {
    const fetchFn = options.fetchImpl ?? fetch;
    preloadCache.set(wasmBaseUrl, entry);
    // Publish the batch before invoking host-provided fetch callbacks.
    entry.pending = Promise.resolve().then(() => prefetchMissing(wasmBaseUrl, entry, fetchFn));
  }
  const files = entry.pending ?? Promise.resolve(PRELOAD_FILES);
  return files.then((names) => ({ wasmBaseUrl, prefetchedFiles: [...names], cached }));
}
