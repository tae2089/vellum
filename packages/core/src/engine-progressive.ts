import { resolveDocumentSource } from "./document-loader.js";
import { VellumError } from "./errors.js";
import { ProgressivePdfLoader } from "./progressive-pdf-loader.js";
import type {
  DocumentAdapter,
  DocumentSource,
  LoadDocumentOptions,
  LoadedDocumentSource,
  RenderOptions,
  ViewerState,
} from "./types.js";

export async function renderEnginePageTiles(
  adapter: DocumentAdapter | null,
  state: ViewerState,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  viewport: { scrollLeft: number; scrollTop: number; width: number; height: number },
  overrides?: Partial<RenderOptions>,
): Promise<number> {
  if (!adapter) throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
  const opts: RenderOptions = {
    scale: overrides?.scale ?? state.zoom,
    rotation: overrides?.rotation ?? state.rotation,
    devicePixelRatio: overrides?.devicePixelRatio,
    priority: overrides?.priority,
    signal: overrides?.signal,
  };
  if (adapter.renderPageTiles) {
    return adapter.renderPageTiles(pageIndex, canvas, viewport, opts);
  }
  await adapter.renderPage(pageIndex, canvas, opts);
  return 0;
}

function extractUrlFileName(urlStr: string): string {
  const raw = urlStr.split("#")[0]?.split("?")[0]?.split("/").pop() || "document.pdf";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Loads a URL document using `ProgressivePdfLoader` when `enableProgressiveStreaming` is true,
 * reporting byte availability progress and falling back cleanly to `resolveDocumentSource`.
 */
export async function resolveDocumentSourceWithProgressive(
  source: DocumentSource,
  options?: LoadDocumentOptions,
): Promise<LoadedDocumentSource> {
  if (
    !options?.enableProgressiveStreaming ||
    !(typeof source === "string" || source instanceof URL)
  ) {
    return resolveDocumentSource(source, options);
  }

  const urlStr = source.toString();
  const chunkSize = options.rangeChunkSize ?? 256 * 1024;
  const loader = new ProgressivePdfLoader({
    url: urlStr,
    chunkSize,
    headers: options.headers,
    credentials: options.credentials,
    signal: options.signal,
    onStateChange: (state) => {
      if (state.totalBytes > 0) {
        options.onProgress?.({
          loaded: state.loadedBytes,
          total: state.totalBytes,
          ratio: Math.min(state.loadedBytes / state.totalBytes, 1),
        });
      }
    },
  });

  try {
    const state = await loader.init();
    if (!state.rangeSupported || state.totalBytes <= 0) {
      loader.clear();
      return resolveDocumentSource(source, options);
    }
    const maxBytes = options.maxDocumentBytes ?? 100 * 1024 * 1024;
    if (state.totalBytes > maxBytes) {
      loader.clear();
      return resolveDocumentSource(source, options);
    }
    const fullBytes = new Uint8Array(state.totalBytes);
    const concurrency = Math.max(1, Math.min(8, Math.floor(options.rangeConcurrency ?? 4)));
    const offsets: number[] = [];
    for (let offset = 0; offset < state.totalBytes; offset += chunkSize) {
      offsets.push(offset);
    }
    let cursor = 0;
    const worker = async () => {
      while (cursor < offsets.length) {
        const offset = offsets[cursor++];
        if (offset === undefined) break;
        const len = Math.min(chunkSize, state.totalBytes - offset);
        const slice = await loader.fetchRange(offset, len);
        fullBytes.set(slice, offset);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, offsets.length) }, worker));
    return {
      bytes: fullBytes,
      fileName: extractUrlFileName(urlStr),
      mimeType: "application/pdf",
      transferable: true,
    };
  } catch {
    loader.clear();
    return resolveDocumentSource(source, options);
  }
}
