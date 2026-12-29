import type { RedactionRegion } from "./annotation-types.js";
import { VellumError } from "./errors.js";
import { isEncryptedOfficeFile } from "./office-encryption.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadDocumentOptions,
  LoadedDocumentSource,
  SearchResult,
  ViewerState,
} from "./types.js";

/** The host may change its options as soon as it observes the loading state. */
export function snapshotEngineLoad(
  config: EngineOptions,
  registered: readonly DocumentAdapter[],
  password?: string,
) {
  const {
    allowedAdapters,
    allowedAssetOrigins,
    assetIntegrity,
    fontIntegrity,
    trustedRootFingerprints,
    hideAddressHeaders,
    ...rest
  } = config;
  const options: EngineOptions = rest;
  if (password !== undefined) options.password = password;
  if (fontIntegrity !== undefined) options.fontIntegrity = { ...fontIntegrity };
  if (assetIntegrity !== undefined) options.assetIntegrity = { ...assetIntegrity };
  if (allowedAdapters !== undefined) options.allowedAdapters = allowedAdapters.slice();
  if (allowedAssetOrigins !== undefined) options.allowedAssetOrigins = allowedAssetOrigins.slice();
  if (trustedRootFingerprints !== undefined)
    options.trustedRootFingerprints = trustedRootFingerprints.slice();
  if (hideAddressHeaders !== undefined) options.hideAddressHeaders = hideAddressHeaders;

  const allowed = options.allowedAdapters && new Set(options.allowedAdapters);
  return {
    options,
    adapters: allowed
      ? registered.filter((adapter) => allowed.has(adapter.id))
      : registered.slice(),
    // A third-party adapter receives its own copy, separate from the document's defaults.
    roots: options.trustedRootFingerprints?.slice(),
  };
}

export function createInitialViewerState(): ViewerState {
  return {
    loaded: false,
    loading: false,
    loadProgress: null,
    error: null,
    errorCode: null,
    document: null,
    currentPage: 1,
    zoom: 1,
    rotation: 0,
    crossOriginIsolated: typeof self !== "undefined" ? Boolean(self.crossOriginIsolated) : false,
  };
}

export function loadedState(document: DocumentInfo): Partial<ViewerState> {
  return { ...createUnloadedStatePatch(), loaded: true, document };
}

export function createUnloadedStatePatch(
  error: string | null = null,
  errorCode: ViewerState["errorCode"] = null,
): Partial<ViewerState> {
  return {
    loaded: false,
    loading: false,
    loadProgress: null,
    document: null,
    currentPage: 1,
    rotation: 0,
    error,
    errorCode,
  };
}

export function collectRedactionRegions(result: SearchResult): RedactionRegion[] {
  const regions: RedactionRegion[] = [];
  for (const match of result.matches) {
    for (const rect of match.rects) {
      regions.push({
        pageIndex: match.pageIndex,
        rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      });
    }
  }
  return regions;
}

export function findMatchingAdapter(
  adapters: DocumentAdapter[],
  resolved: LoadedDocumentSource,
): DocumentAdapter {
  const header = resolved.randomAccess?.headerBytes ?? resolved.bytes;
  const adapter = adapters.find((a) => a.canHandle(resolved.mimeType, resolved.fileName, header));
  // The HWP adapter claims every OLE2 file; a host adapter that decrypts Office files still wins.
  if ((!adapter || adapter.id === "hwp-wasm") && isEncryptedOfficeFile(header)) {
    throw new VellumError(
      "OFFICE_ENCRYPTED_UNSUPPORTED",
      "Password-protected Office files are not supported.",
    );
  }
  if (!adapter) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported document format: "${resolved.fileName}" (${resolved.mimeType || "unknown"})`,
      { details: { fileName: resolved.fileName, mimeType: resolved.mimeType || "unknown" } },
    );
  }
  return adapter;
}

/** Materializes full bytes only for adapters that do not opt into `RandomAccessSource` (#3971). */
export async function prepareSourceForAdapter(
  adapter: DocumentAdapter,
  resolved: LoadedDocumentSource,
  inMemoryMaxBytes: number | undefined,
  loadOpts?: LoadDocumentOptions,
): Promise<LoadedDocumentSource> {
  const ra = resolved.randomAccess;
  if (adapter.supportsRandomAccess || !ra || resolved.bytes.byteLength >= ra.size) {
    return resolved;
  }
  const limit = inMemoryMaxBytes ?? 100 * 1024 * 1024;
  const bytes = await ra.readAll({
    maxBytes: limit,
    signal: loadOpts?.signal,
    onProgress: loadOpts?.onProgress,
  });
  return { ...resolved, bytes, transferable: true };
}
