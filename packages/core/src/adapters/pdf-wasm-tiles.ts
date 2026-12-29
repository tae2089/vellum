import { VellumError } from "../errors.js";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../local-file-chunk-reader.js";
import type {
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageInfo,
  RenderOptions,
} from "../types.js";
import type { PdfWorkerClient } from "../worker/worker-client.js";
import { initPdfWorker } from "./worker-document-load.js";

export type ProgressiveAdapterLoadOptions = EngineOptions & {
  blob?: Blob;
  fileName?: string;
  chunkSize?: number;
  maxDocumentBytes?: number;
  maxInMemoryBytes?: number;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
};

export async function runPdfWasmProgressiveLoad(
  workerClient: PdfWorkerClient,
  url: string,
  options: ProgressiveAdapterLoadOptions,
  resolveWasmBaseUrl: (assetsPath: string) => string,
  check?: () => void,
): Promise<DocumentInfo> {
  if (
    options.requireCrossOriginIsolated &&
    typeof self !== "undefined" &&
    !self.crossOriginIsolated
  ) {
    throw new VellumError(
      "COOP_COEP_MISSING",
      "Vellum PDF WASM engine requires SharedArrayBuffer.",
    );
  }
  const base = resolveWasmBaseUrl(options.assetsPath ?? "/vellum-assets");
  await initPdfWorker(workerClient, base, options);
  check?.();
  const { document: docInfo } = await workerClient.openProgressive({
    url,
    blob: options.blob,
    fileName: options.fileName,
    password: options.password,
    chunkSize: options.chunkSize,
    maxDocumentBytes: options.maxDocumentBytes,
    maxInMemoryBytes: options.maxInMemoryBytes,
    headers: options.headers,
    credentials: options.credentials,
  });
  return docInfo;
}

/** Routes large `RandomAccessSource` PDFs (`Blob` or HTTP `206 Range`) through `openProgressive`. */
export async function loadPdfWasmFromSource(
  worker: PdfWorkerClient,
  source: LoadedDocumentSource,
  options: EngineOptions,
  resolveWasmBaseUrl: (assetsPath: string) => string,
  check: () => void,
): Promise<DocumentInfo> {
  const ra = source.randomAccess;
  if (
    ra &&
    ra.size > LOCAL_CHUNK_STREAM_THRESHOLD_BYTES &&
    ((ra.kind === "blob" && ra.blob) || (ra.kind === "range" && ra.url))
  ) {
    return runPdfWasmProgressiveLoad(
      worker,
      ra.url ?? `blob-local://${source.fileName}`,
      {
        ...options,
        blob: ra.blob,
        fileName: source.fileName,
        maxInMemoryBytes: options.maxDocumentBytes,
        headers: ra.headers,
        credentials: ra.credentials,
      },
      resolveWasmBaseUrl,
      check,
    );
  }
  const wasmBaseUrl = resolveWasmBaseUrl(options.assetsPath ?? "/vellum-assets");
  await initPdfWorker(worker, wasmBaseUrl, options);
  check();
  return worker.open(source.bytes, source.fileName, options.password, source.transferable === true);
}

import {
  computeVisibleTiles,
  shouldUseTiledRendering,
  type TileLruCache,
  type TileScheduleOptions,
  type ViewportBounds,
} from "../tile-scheduler.js";

const TILE_FETCH_CONCURRENCY = 4;

function resolveTileBackingSize(
  pageInfo: PageInfo,
  options: RenderOptions,
): { cssWidth: number; cssHeight: number; fullWidth: number; fullHeight: number; dpr: number } {
  const rawDpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const swapped = rotation === 90 || rotation === 270;
  const cssWidth = Math.max(
    1,
    Math.round((swapped ? pageInfo.height : pageInfo.width) * options.scale),
  );
  const cssHeight = Math.max(
    1,
    Math.round((swapped ? pageInfo.width : pageInfo.height) * options.scale),
  );
  // Cap backing-store dimensions and total pixels (16MP / 8192px) to prevent OOM at extreme zoom (#601).
  const maxScale = Math.min(
    8192 / cssWidth,
    8192 / cssHeight,
    Math.sqrt(16_777_216 / (cssWidth * cssHeight)),
  );
  const dpr = Math.max(0.25, Math.min(rawDpr, maxScale));
  return {
    cssWidth,
    cssHeight,
    fullWidth: Math.max(1, Math.round(cssWidth * dpr)),
    fullHeight: Math.max(1, Math.round(cssHeight * dpr)),
    dpr,
  };
}

/**
 * Renders only visible viewport tiles via PDFium clip rendering when `scale >= minZoomForTiling`.
 * Uncached tiles are fetched in bounded parallel batches and support `AbortSignal` cancellation.
 */
export async function renderPdfWasmPageTiles(
  pages: PageInfo[],
  workerClient: PdfWorkerClient,
  tileCache: TileLruCache<Uint8ClampedArray<ArrayBuffer>>,
  renderFullPage: (
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ) => Promise<void>,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  viewport: ViewportBounds,
  options: RenderOptions & TileScheduleOptions,
  isCurrentDoc?: () => boolean,
): Promise<number> {
  if (!shouldUseTiledRendering(options.scale, options.minZoomForTiling)) {
    await renderFullPage(pageIndex, canvas, options);
    return 0;
  }
  const pageInfo = pages[pageIndex];
  if (!pageInfo) {
    throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
      details: { pageIndex },
    });
  }
  if (options.signal?.aborted) return 0;

  const rotation = options.rotation ?? 0;
  const { cssWidth, cssHeight, fullWidth, fullHeight, dpr } = resolveTileBackingSize(
    pageInfo,
    options,
  );
  if (canvas.width !== fullWidth || canvas.height !== fullHeight) {
    canvas.width = fullWidth;
    canvas.height = fullHeight;
  }
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;

  const scaledViewport: ViewportBounds = {
    scrollLeft: viewport.scrollLeft * dpr,
    scrollTop: viewport.scrollTop * dpr,
    width: viewport.width * dpr,
    height: viewport.height * dpr,
  };
  const tiles = computeVisibleTiles(
    pageIndex,
    fullWidth,
    fullHeight,
    scaledViewport,
    options.scale,
    { ...options, rotation },
  );
  // Bitmaps with and without the saved text boxes are different pictures.
  const cacheKey = (key: (typeof tiles)[number]["key"]) =>
    options.hideOverlayText ? `${key}|overlay` : key;
  const ctx = canvas.getContext("2d");
  const missing: typeof tiles = [];

  for (const tile of tiles) {
    const cached = tileCache.get(cacheKey(tile.key));
    const expectedBytes = tile.width * tile.height * 4;
    if (cached && cached.byteLength === expectedBytes) {
      ctx?.putImageData(new ImageData(cached, tile.width, tile.height), tile.x, tile.y);
    } else {
      missing.push(tile);
    }
  }

  const isCancelled = () => Boolean(options.signal?.aborted) || isCurrentDoc?.() === false;
  let cursor = 0;
  const fetchAndPaint = async (tile: (typeof tiles)[number]): Promise<void> => {
    const rendered = await workerClient.renderTile(
      {
        pageIndex,
        fullWidth,
        fullHeight,
        tileX: tile.x,
        tileY: tile.y,
        tileWidth: tile.width,
        tileHeight: tile.height,
        rotation,
        ...(options.hideOverlayText && { hideOverlayText: true }),
      },
      {
        priority: options.priority ?? "high",
        signal: options.signal,
        tag: `tile:${pageIndex}`,
      },
    );
    if (isCancelled() || rendered.pixels.byteLength !== tile.width * tile.height * 4) return;
    tileCache.set(cacheKey(tile.key), rendered.pixels);
    ctx?.putImageData(new ImageData(rendered.pixels, tile.width, tile.height), tile.x, tile.y);
  };
  const workers = Array.from(
    { length: Math.min(TILE_FETCH_CONCURRENCY, missing.length) },
    async () => {
      while (cursor < missing.length) {
        if (isCancelled()) return;
        const tile = missing[cursor++];
        if (tile) await fetchAndPaint(tile);
      }
    },
  );
  await Promise.all(workers);
  return tiles.length;
}
