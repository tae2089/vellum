import { resolveSafeWasmBaseUrl } from "../url-policy.js";

export interface PreloadVellumOptions {
  assetsPath?: string;
  allowedAssetOrigins?: readonly string[];
  fetchImpl?: typeof fetch;
}

export interface PreloadVellumResult {
  wasmBaseUrl: string;
  prefetchedFiles: string[];
  cached: boolean;
}

// Match pdfium-loader.ts and the binaries resolved by the two Emscripten modules.
const PRELOAD_FILES = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"] as const;

const preloadCache = new Map<string, Promise<PreloadVellumResult>>();

/**
 * Clears cached `preloadVellum()` promises (intended for unit tests and asset path swaps).
 */
export function resetPreloadVellumCache(): void {
  preloadCache.clear();
}

/**
 * Prefetches Vellum's Dual-WASM runtime files in the background with duplicate-call deduplication.
 * Safe to call before mounting `<vellum-viewer>` to reduce time-to-first-page (#1038).
 */
export function preloadVellum(options: PreloadVellumOptions = {}): Promise<PreloadVellumResult> {
  const wasmBaseUrl = resolveSafeWasmBaseUrl(
    options.assetsPath ?? "/vellum-assets",
    options.allowedAssetOrigins,
  );
  const existing = preloadCache.get(wasmBaseUrl);
  if (existing) {
    return existing.then((res) => ({ ...res, cached: true }));
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const task = (async (): Promise<PreloadVellumResult> => {
    const prefetchedFiles: string[] = [];
    await Promise.all(
      PRELOAD_FILES.map(async (file) => {
        try {
          const res = await fetchFn(`${wasmBaseUrl}/${file}`);
          if (res.ok) prefetchedFiles.push(file);
        } catch {
          // Non-fatal: runtime loader handles missing/offline assets on open().
        }
      }),
    );
    return { wasmBaseUrl, prefetchedFiles, cached: false };
  })();
  preloadCache.set(wasmBaseUrl, task);
  return task;
}
