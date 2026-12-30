import { type DocumentSource, openPdfMetadataInWorker, type VellumEngine } from "@vellum-sdk/core";
import type { ViewMode } from "../components/viewer-toolbar.js";
import {
  computeAnchoredZoomScrollTop,
  estimatePageAtScrollTop,
} from "../components/viewer-viewport.js";
import {
  describeLoadSource,
  isWorkerAbortedCode,
  type LoadFailure,
  loadFailureReason,
} from "./load-failure.js";
import { scaleScrollForZoomAnchor } from "./viewport-dom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";
import { computeVisiblePageNumber } from "./viewport-scroll.js";

const readers = new WeakMap<ViewportRenderController, AbortController>();

// A delayed initial metadata read must still deliver attachments after a merge.
const obsoleteLayers = new WeakSet<AbortController>();
export async function mergeViewerDocument(
  source: DocumentSource,
  getEngine: () => VellumEngine,
  renderer: ViewportRenderController,
  patch: (meta: Record<string, unknown>) => void,
) {
  const engine = getEngine();
  const before = engine.getState().document;
  // A Worker may detach the source's buffer, so describe it first.
  const label = describeLoadSource(source);
  patch({ loadFailure: null });
  let doc: Awaited<ReturnType<VellumEngine["mergeDocument"]>>;
  try {
    doc = await engine.mergeDocument(source);
  } catch (err) {
    const reason = loadFailureReason(err);
    const { document, loading } = engine.getState();
    const current = engine === getEngine() && document === before && !loading;
    // A stopped worker has its own notice.
    if (before && current && !isWorkerAbortedCode(reason.code))
      patch({ loadFailure: { ...label, ...reason, operation: "merge" } satisfies LoadFailure });
    throw err;
  }
  if (!doc.mergedLayers || engine !== getEngine() || engine.getState().document !== doc) return;
  patch({
    pdfLayers: doc.mergedLayers.pdfLayers,
    pdfLayerLimitExceeded: !!doc.mergedLayers.pdfLayerLimitExceeded,
  });
  const reader = readers.get(renderer);
  if (reader) obsoleteLayers.add(reader);
}

export function cancelPdfMetadata(renderer: ViewportRenderController): void {
  readers.get(renderer)?.abort();
  readers.delete(renderer);
}

/** Read metadata separately so page rendering and user actions can proceed (#1533). */
export async function extractPdfToolsMetadata(
  source: DocumentSource,
  engine: VellumEngine,
  renderer: ViewportRenderController,
  patch: (meta: Record<string, unknown>) => void,
  report: (error: unknown) => void,
): Promise<void> {
  cancelPdfMetadata(renderer);
  const reader = new AbortController();
  readers.set(renderer, reader);
  const options = { signal: reader.signal, trustedTypesPolicy: engine.trustedTypesPolicy };
  try {
    const input =
      typeof source === "string" || source instanceof URL ? await engine.saveDocument() : source;
    let result = await openPdfMetadataInWorker(input, options);
    if (result === "encrypted" && !reader.signal.aborted) {
      // Only the document engine can supply an unlocked snapshot (#534).
      const snapshot = await engine.saveDocument({
        removeSecurity: true,
        allowBreakingSignatures: true,
      });
      result = await openPdfMetadataInWorker(snapshot, options);
    }
    if (result && result !== "encrypted" && !reader.signal.aborted) {
      if (obsoleteLayers.has(reader)) patch({ pdfAttachments: result.pdfAttachments });
      else patch(result);
    }
  } catch (error) {
    if (!reader.signal.aborted) report(error);
  }
}

/** Applies a zoom update while keeping the focal viewport anchor and current page synced (#422). */
export function applyZoomWithAnchor(params: {
  nextZoom: number;
  anchor?: { x: number; y: number };
  engine: VellumEngine;
  renderRoot: DocumentFragment | HTMLElement;
  renderer: ViewportRenderController;
  viewMode: ViewMode;
  updateComplete: Promise<boolean>;
  setupObserver: (force: boolean) => void;
  emitPageChange: (page: number) => void;
}): void {
  const { engine, renderRoot, renderer, viewMode } = params;
  const st = engine.getState();
  const viewport = renderRoot.querySelector<HTMLElement>(".viewport");
  const oldZoom = st.zoom;
  const prevScrollTop = viewport?.scrollTop ?? 0;
  const prevScrollLeft = viewport?.scrollLeft ?? 0;
  engine.setZoom(params.nextZoom);
  const newZoom = engine.getState().zoom;
  renderer.clearPageCache();
  void params.updateComplete.then(() => {
    const vp = renderRoot.querySelector<HTMLElement>(".viewport");
    const pages = st.document?.pages ?? [];
    if (vp) {
      if (pages.length > 0 && viewMode !== "single" && oldZoom > 0 && newZoom > 0) {
        vp.scrollTop = computeAnchoredZoomScrollTop(
          pages,
          oldZoom,
          newZoom,
          st.rotation,
          viewMode,
          prevScrollTop,
          vp.clientHeight,
          params.anchor?.y,
        );
        const ratio = newZoom / oldZoom;
        const ax = params.anchor?.x ?? vp.clientWidth / 2;
        vp.scrollLeft = Math.max(0, Math.round((prevScrollLeft + ax) * ratio - ax));
      } else {
        scaleScrollForZoomAnchor(
          vp,
          oldZoom,
          newZoom,
          prevScrollTop,
          prevScrollLeft,
          params.anchor,
        );
      }
    }
    params.setupObserver(true);
    const nextState = engine.getState();
    if (nextState.document) {
      void renderer.renderThumbnails(renderRoot, nextState.document, engine, nextState.rotation);
      if (vp) {
        const detected = computeVisiblePageNumber(vp, (top, h) =>
          estimatePageAtScrollTop(top, h, nextState.document?.pages ?? [], nextState, viewMode),
        );
        if (detected !== null && detected !== nextState.currentPage) {
          engine.setCurrentPage(detected);
          params.emitPageChange(detected);
        }
      }
    }
  });
}
