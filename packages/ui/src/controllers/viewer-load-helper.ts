import type {
  DocumentSource,
  LoadDocumentOptions,
  VellumEngine,
  VellumLocale,
  ViewerState,
} from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";
import { buildLoadDocContext } from "./viewer-host-actions.js";
import { loadViewerDocument } from "./viewer-lifecycle.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";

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
