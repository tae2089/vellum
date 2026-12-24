import type { RedactionRegion } from "./annotation-types.js";
import { VellumError } from "./errors.js";
import type { DocumentAdapter, LoadedDocumentSource, SearchResult, ViewerState } from "./types.js";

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
  const adapter = adapters.find((a) =>
    a.canHandle(resolved.mimeType, resolved.fileName, resolved.bytes),
  );
  if (!adapter) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported document format: "${resolved.fileName}" (${resolved.mimeType || "unknown"})`,
      { details: { fileName: resolved.fileName, mimeType: resolved.mimeType || "unknown" } },
    );
  }
  return adapter;
}
