import type { DocumentInfo, Rotation, VellumEngine, VellumLocale } from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";
import { cancelPdfMetadata } from "./viewer-tools-zoom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";

export async function runViewerPageMutation(
  op: () => Promise<unknown>,
  onSuccess: () => void,
  onError: (err: unknown) => void,
): Promise<void> {
  try {
    await op();
    onSuccess();
  } catch (err) {
    onError(err);
    throw err;
  }
}

export function resetViewerCaches(
  renderer: ViewportRenderController,
  search: { clear: () => void },
  annotations: AnnotationController,
  patch: (next: Record<string, unknown>) => void,
): void {
  cancelPdfMetadata(renderer);
  renderer.reset();
  search.clear();
  annotations.reset();
  patch({
    signatureReport: null,
    signaturePanelOpen: false,
    warningsExpanded: false,
    warningsDismissed: false,
    pdfLayers: [],
    pdfLayerLimitExceeded: false,
    pdfAttachments: [],
    encryptNotice: null,
  });
}

export function handleViewerSrcChange(
  src: string,
  prevSrc: unknown,
  initialSrcLoadedInConnect: string | null,
  clearInitial: () => void,
  loadDoc: (src: string) => void,
  clearDoc: () => void,
  hasNonStringSource = false,
): void {
  clearInitial();
  if (src && src === initialSrcLoadedInConnect) return;
  if (src) {
    loadDoc(src);
  } else if (typeof prevSrc === "string" && prevSrc.length > 0 && !hasNonStringSource) {
    // Only clear when transitioning from a non-empty src; initial empty mount or
    // an imperative non-string loadDocument() must not clear the active document (#306, #506).
    clearDoc();
  }
}

export function syncThumbAfterGoTo(
  renderRoot: DocumentFragment | HTMLElement,
  engine: VellumEngine,
  renderer: ViewportRenderController,
  current: number,
  _rotation?: Rotation,
): void {
  renderRoot
    .querySelector<HTMLElement>(`.thumb-item[data-thumb-page="${current - 1}"]`)
    ?.scrollIntoView({ block: "nearest" });
  const st = engine.getState();
  if (st.document) void renderer.renderThumbnails(renderRoot, st.document, engine, st.rotation);
}

export type { DocumentInfo, VellumLocale };
