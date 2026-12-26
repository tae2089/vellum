import {
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import type { AnnotationController } from "./annotation-controller.js";
import { buildLoadDocContext } from "./viewer-host-actions.js";
import { loadViewerDocument } from "./viewer-lifecycle.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";

function extractSourceFileName(source: DocumentSource): string {
  if (typeof source === "string") {
    const clean = source.split("?")[0]?.split("#")[0] ?? source;
    return clean.split("/").pop() || clean;
  }
  if (typeof File !== "undefined" && source instanceof File) return source.name;
  if ("fileName" in source && typeof source.fileName === "string") return source.fileName;
  return "document";
}

/** Formats a localized error notice naming the failed file and reason (#1345). */
export function formatLoadErrorNotice(
  locale: VellumLocale,
  source: DocumentSource,
  err: unknown,
): string {
  const prefix = getMessages(locale).ui.openFileFailed;
  const name = extractSourceFileName(source);
  const reason = err instanceof Error ? err.message : String(err);
  return `${prefix}: ${name} — ${reason}`;
}

export function mergeViewerLoadOptions(
  defaultMaxBytes: number | undefined,
  options?: LoadDocumentOptions,
): LoadDocumentOptions | undefined {
  if (defaultMaxBytes === undefined || options?.maxDocumentBytes !== undefined) return options;
  return { ...options, maxDocumentBytes: defaultMaxBytes };
}

export async function runHostLoadDocument(
  host: {
    renderRoot: DocumentFragment | HTMLElement;
    locale: VellumLocale;
    maxDocumentBytes?: number;
    viewerState: ViewerState;
    updateComplete: Promise<boolean>;
    requestUpdate: () => void;
  },
  epoch: number,
  source: DocumentSource,
  options: LoadDocumentOptions | undefined,
  deps: {
    engine: VellumEngine;
    renderer: ViewportRenderController;
    annotations: AnnotationController;
    getLoadEpoch: () => number;
    patch: (n: Record<string, unknown>) => void;
    resetCaches: () => void;
    setupObserver: (f: boolean) => void;
    emitDoc: (d: unknown) => void;
    emitError: (e: unknown) => void;
  },
): Promise<boolean> {
  return loadViewerDocument(
    buildLoadDocContext(
      deps.engine,
      host.renderRoot,
      deps.renderer,
      deps.annotations,
      host.locale,
      epoch,
      deps.getLoadEpoch,
      () => host.viewerState,
      host.updateComplete,
      deps.resetCaches,
      deps.setupObserver,
      deps.patch,
      deps.emitDoc,
      deps.emitError,
      () => host.requestUpdate(),
    ),
    source,
    mergeViewerLoadOptions(host.maxDocumentBytes, options),
  );
}
