import type { DocumentInfo, Rotation, VellumEngine, VellumLocale } from "@vellum-sdk/core";
import {
  abortTracked,
  isThumbCanvasCached,
  MAX_CACHED_THUMBS,
  pruneThumbMap,
  touchMapKey,
} from "./viewport-cache-helpers.js";
import type { ViewportInterruption } from "./viewport-interruption.js";
import { thumbnailScale } from "./viewport-thumb-heights.js";

export interface ThumbRenderState {
  renderedThumbs: Map<number, HTMLCanvasElement>;
  inflightThumbs: Map<number, HTMLCanvasElement>;
  thumbAbortControllers: Map<number, AbortController>;
  getEpoch: () => number;
  locale?: VellumLocale;
  interruption: ViewportInterruption;
}

export async function renderSingleThumbnailItem(
  state: ThumbRenderState,
  canvas: HTMLCanvasElement,
  doc: DocumentInfo,
  engine: VellumEngine,
  rotation: Rotation,
): Promise<void> {
  const idx = Number(canvas.dataset.page);
  const page = doc.pages[idx];
  if (!page || state.inflightThumbs.get(idx) === canvas) return;
  if (isThumbCanvasCached(state.renderedThumbs, idx, canvas)) {
    touchMapKey(state.renderedThumbs, idx);
    return;
  }
  const epoch = state.getEpoch();
  const report = state.interruption.forDocument(engine);
  abortTracked(state.thumbAbortControllers, idx);
  const controller = new AbortController();
  state.thumbAbortControllers.set(idx, controller);
  state.inflightThumbs.set(idx, canvas);
  try {
    await engine.renderPage(idx, canvas, {
      scale: thumbnailScale(page, rotation),
      rotation,
      devicePixelRatio: 1,
      priority: "low",
      signal: controller.signal,
      ...(state.locale ? { locale: state.locale } : {}),
    });
    if (!controller.signal.aborted && epoch === state.getEpoch()) {
      canvas.dataset.renderedPage = String(idx);
      state.renderedThumbs.set(idx, canvas);
      pruneThumbMap(state.renderedThumbs, MAX_CACHED_THUMBS);
    }
  } catch (error) {
    if (!controller.signal.aborted && epoch === state.getEpoch()) report(error);
  } finally {
    if (state.thumbAbortControllers.get(idx) === controller) {
      state.thumbAbortControllers.delete(idx);
    }
    if (epoch === state.getEpoch() && state.inflightThumbs.get(idx) === canvas) {
      state.inflightThumbs.delete(idx);
    }
  }
}
