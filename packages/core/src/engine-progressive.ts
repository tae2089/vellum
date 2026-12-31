import { checkRequest, progressiveOptions } from "./adapters/adapter-load.js";
import {
  extractFileName,
  resolveDocumentSource,
  resolveMaxDocumentBytes,
  resolveMimeType,
} from "./document-loader.js";
import { findMatchingAdapter, prepareSourceForAdapter } from "./engine-state.js";
import { VellumError } from "./errors.js";
import { checkLocalSource } from "./local-file-chunk-reader.js";
import { ProgressivePdfLoader } from "./progressive-pdf-loader.js";
import { resolveRandomAccessDocumentSource } from "./random-access-loader.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  DocumentSource,
  EngineOptions,
  LoadDocumentOptions,
  LoadedDocumentSource,
  RenderOptions,
  ViewerState,
} from "./types.js";

const KNOWN_NON_PDF_EXT_RE =
  /\.(?:docx?|xlsx?|pptx?|hwpx?|png|jpe?g|gif|webp|tiff?|bmp|eml|msg|dxf|dwg|ifc|stl|obj|glb|gltf|dcm)(?:$|[?#])/i;

export async function tryLoadProgressiveViaAdapter(
  adapters: readonly DocumentAdapter[],
  source: DocumentSource,
  engineOpts: EngineOptions,
  loadOpts?: LoadDocumentOptions,
): Promise<{ adapter: DocumentAdapter; docInfo: DocumentInfo } | null> {
  if (
    !loadOpts?.enableProgressiveStreaming ||
    !(typeof source === "string" || source instanceof URL)
  ) {
    return null;
  }
  // Honor AbortSignal before starting progressive fetch (#877).
  if (loadOpts.signal?.aborted) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Document load was aborted.");
  }
  const urlStr = source.toString();
  // Never hijack non-PDF URLs onto the PDF progressive adapter (#880).
  if (KNOWN_NON_PDF_EXT_RE.test(urlStr)) {
    return null;
  }
  const adapter = adapters.find(
    (a) =>
      a.id === "pdf-wasm" &&
      typeof (a as { loadProgressive?: unknown }).loadProgressive === "function",
  ) as
    | (DocumentAdapter & {
        loadProgressive: (u: string, o: Record<string, unknown>) => Promise<DocumentInfo>;
      })
    | undefined;
  if (!adapter) return null;
  try {
    const docInfo = await adapter.loadProgressive(
      urlStr,
      progressiveOptions(engineOpts, {
        ...engineOpts,
        password: loadOpts.password,
        chunkSize: loadOpts.rangeChunkSize,
        maxDocumentBytes: resolveMaxDocumentBytes({
          maxDocumentBytes: loadOpts.maxDocumentBytes ?? engineOpts.maxDocumentBytes,
        }),
        headers: loadOpts.headers,
        credentials: loadOpts.credentials,
        signal: loadOpts.signal,
        onProgress: loadOpts.onProgress,
      }),
    );
    return { adapter, docInfo };
  } catch (err) {
    if (loadOpts.signal?.aborted || isSizeLimitError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    // If PDFium rejected non-PDF bytes (e.g. error code 3), fall back to adapter auto-detection (#880).
    if (/error code 3|not a pdf|format/i.test(msg)) return null;
    throw err;
  }
}

export async function renderEnginePageTiles(
  adapter: DocumentAdapter | null,
  state: ViewerState,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  viewport?: { scrollLeft: number; scrollTop: number; width: number; height: number },
  overrides?: Partial<RenderOptions>,
): Promise<number> {
  if (!adapter) throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
  const opts: RenderOptions = {
    scale: overrides?.scale ?? state.zoom,
    rotation: overrides?.rotation ?? state.rotation,
    devicePixelRatio: overrides?.devicePixelRatio,
    priority: overrides?.priority,
    signal: overrides?.signal,
    print: overrides?.print,
    hideOverlayText: overrides?.hideOverlayText,
    locale: overrides?.locale,
  };
  if (viewport && adapter.renderPageTiles) {
    return adapter.renderPageTiles(pageIndex, canvas, viewport, opts);
  }
  await adapter.renderPage(pageIndex, canvas, opts);
  return 0;
}

function isSizeLimitError(err: unknown): boolean {
  return (
    err instanceof VellumError &&
    err.code === "FETCH_FAILED" &&
    typeof err.details === "object" &&
    err.details !== null &&
    ("maxDocumentBytes" in err.details || "maxRangeBytes" in err.details)
  );
}

function buildLoadedSource(
  bytes: Uint8Array,
  urlStr: string,
  loader: ProgressivePdfLoader,
): LoadedDocumentSource {
  const meta = loader.getResponseMeta();
  return {
    bytes,
    fileName: extractFileName(urlStr, meta.contentDisposition),
    mimeType: resolveMimeType(meta.contentType, bytes),
    transferable: true,
  };
}

function mergeProgressiveOptions(
  rawOptions?: LoadDocumentOptions,
  defaultMaxBytes?: number,
  onProgressOverride?: LoadDocumentOptions["onProgress"],
  defaultMaxStreamingBytes?: number,
): LoadDocumentOptions | undefined {
  if (
    defaultMaxBytes === undefined &&
    defaultMaxStreamingBytes === undefined &&
    !onProgressOverride
  )
    return rawOptions;
  return {
    ...rawOptions,
    ...(defaultMaxBytes !== undefined && rawOptions?.maxDocumentBytes === undefined
      ? { maxDocumentBytes: defaultMaxBytes }
      : {}),
    ...(defaultMaxStreamingBytes !== undefined &&
    rawOptions?.maxStreamingDocumentBytes === undefined
      ? { maxStreamingDocumentBytes: defaultMaxStreamingBytes }
      : {}),
    ...(onProgressOverride ? { onProgress: onProgressOverride } : {}),
  };
}

/**
 * Loads a URL document using `ProgressivePdfLoader` when `enableProgressiveStreaming` is true,
 * reporting byte availability progress and falling back cleanly to `resolveDocumentSource`.
 */
export async function resolveDocumentSourceWithProgressive(
  source: DocumentSource,
  rawOptions?: LoadDocumentOptions,
  defaultMaxBytes?: number,
  onProgressOverride?: LoadDocumentOptions["onProgress"],
  defaultMaxStreamingBytes?: number,
): Promise<LoadedDocumentSource> {
  const options = mergeProgressiveOptions(
    rawOptions,
    defaultMaxBytes,
    onProgressOverride,
    defaultMaxStreamingBytes,
  );
  if (
    !options?.enableProgressiveStreaming ||
    !(typeof source === "string" || source instanceof URL)
  ) {
    return resolveDocumentSource(source, options);
  }

  const urlStr = source.toString();
  const chunkSize = options.rangeChunkSize ?? 256 * 1024;
  const maxDocumentBytes = resolveMaxDocumentBytes(options);
  const loader = new ProgressivePdfLoader({
    url: urlStr,
    chunkSize,
    maxDocumentBytes,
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
    if (!state.rangeSupported) {
      const fallbackBytes = loader.getFullFallbackBytes();
      if (fallbackBytes && fallbackBytes.byteLength > 0) {
        return buildLoadedSource(fallbackBytes, urlStr, loader);
      }
      loader.clear();
      return resolveDocumentSource(source, options);
    }
    if (state.totalBytes <= 0) {
      loader.clear();
      return resolveDocumentSource(source, options);
    }
    const concurrency = Math.min(8, options.rangeConcurrency ?? 4);
    const finalBytes = await loader.materializeAll(concurrency);
    const loaded = buildLoadedSource(finalBytes, urlStr, loader);
    // Free cached HTTP 206 chunks immediately to avoid 2x peak memory on 100 MB+ files.
    loader.clear();
    return loaded;
  } catch (err) {
    loader.clear();
    if (isSizeLimitError(err) || options.signal?.aborted) {
      throw err;
    }
    return resolveDocumentSource(source, options);
  }
}

/** Coordinates progressive, random-access (64 KiB header), and legacy in-memory engine loads. */
export async function runEngineDocumentLoad(params: {
  adapters: DocumentAdapter[];
  source: DocumentSource;
  opts: EngineOptions;
  loadOptions?: LoadDocumentOptions;
  onProgress: (progress: import("./types.js").LoadProgress) => void;
  onCandidate: (adapter: DocumentAdapter) => void;
}): Promise<{ candidate: DocumentAdapter; docInfo: DocumentInfo }> {
  const { adapters, source, opts, loadOptions, onProgress, onCandidate } = params;
  const prog = await tryLoadProgressiveViaAdapter(adapters, source, opts, loadOptions);
  if (prog) {
    onCandidate(prog.adapter);
    return { candidate: prog.adapter, docInfo: prog.docInfo };
  }
  checkRequest(opts);
  const merged = mergeProgressiveOptions(
    loadOptions,
    opts.maxDocumentBytes,
    onProgress,
    opts.maxStreamingDocumentBytes,
  );
  const hasStreamingAdapter = adapters.some((a) => a.supportsRandomAccess);
  const resolved = hasStreamingAdapter
    ? await resolveRandomAccessDocumentSource(source, merged)
    : await resolveDocumentSourceWithProgressive(
        source,
        loadOptions,
        opts.maxDocumentBytes,
        onProgress,
      );
  checkLocalSource(source, loadOptions?.signal);
  checkRequest(opts);
  const candidate = findMatchingAdapter(adapters, resolved);
  onCandidate(candidate);
  const prepared = await prepareSourceForAdapter(
    candidate,
    resolved,
    opts.maxDocumentBytes,
    merged,
  );
  try {
    const docInfo = await candidate.load(prepared, opts);
    checkLocalSource(source, loadOptions?.signal);
    return { candidate, docInfo };
  } catch (err) {
    // Adapters read the rest of a large file themselves and never see the signal,
    // so a cancelled load can end late with a document or an unrelated error.
    checkLocalSource(source, loadOptions?.signal);
    throw err;
  }
}
