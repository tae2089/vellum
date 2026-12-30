import {
  type DocumentInfo,
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type PdfSignatureReport,
  type RedactionResult,
  type SearchMatch,
  type VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import type { VellumToolsHubElement } from "../components/tools-hub-panel.js";
import type { ViewMode } from "../components/viewer-toolbar.js";
import {
  computePageScrollTop,
  estimatePageAtScrollTop,
  VIEWPORT_PADDING_PX,
} from "../components/viewer-viewport.js";
import type { AnnotationController } from "./annotation-controller.js";
import {
  dispatchViewerShortcut,
  isActiveViewerForShortcut,
  setActiveViewerHost,
} from "./keyboard-controller.js";
import { describeLoadSource, loadFailureReason } from "./load-failure.js";
import { isMatchVisible, scrollToMatch } from "./search-reveal.js";
import {
  bindViewerHostListeners,
  closeViewerSignatureModal,
  createViewerAnnotHandlers,
  handleViewerAnnotEnd,
  handleViewerAnnotStart,
  unbindViewerHostListeners,
} from "./viewer-annot-lifecycle.js";
import { createViewerKeyArgs, isInvalidPasswordError } from "./viewer-shell-props.js";
import {
  applyZoomWithAnchor,
  cancelPdfMetadata,
  extractPdfToolsMetadata,
} from "./viewer-tools-zoom.js";
import { alignFittedPage, openViewerSearch, scrollToPageSlot } from "./viewport-dom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";
import type { ViewportScrollSync } from "./viewport-scroll.js";

export { createViewerEngine } from "./viewer-engine.js";
export { applyZoomWithAnchor };

export interface LoadDocumentContext {
  engine: VellumEngine;
  renderRoot: DocumentFragment | HTMLElement;
  renderer: ViewportRenderController;
  annotations: AnnotationController;
  locale: VellumLocale;
  getEpoch: () => number;
  isCurrentEpoch: (epoch: number) => boolean;
  getViewerState: () => ViewerState | undefined;
  updateComplete: Promise<boolean>;
  resetCaches: () => void;
  setupObserver: (force: boolean) => void;
  patch: (next: Record<string, unknown>) => void;
  emitDocumentLoad: (doc: DocumentInfo) => void;
  emitError: (err: unknown) => void;
  requestUpdate: () => void;
}

export async function loadViewerDocument(
  ctx: LoadDocumentContext,
  source: DocumentSource,
  options?: LoadDocumentOptions,
): Promise<boolean> {
  const epoch = ctx.getEpoch();
  const label = describeLoadSource(source);
  ctx.patch({ loadFailure: null });
  try {
    const doc = await ctx.engine.load(source, options);
    if (!ctx.isCurrentEpoch(epoch)) return false;
    ctx.resetCaches();
    ctx.patch({
      passwordModalOpen: false,
      passwordError: "",
      pendingPasswordSource: null,
    });
    const onMetadataError = (error: unknown) => {
      if (ctx.isCurrentEpoch(epoch) && !ctx.renderer.interruption?.report(ctx.engine, error))
        ctx.emitError(error);
    };
    // Tie the reader to the displayed PDF. A failed replacement keeps that PDF open.
    if (doc.mimeType === "application/pdf") {
      void extractPdfToolsMetadata(source, ctx.engine, ctx.renderer, ctx.patch, onMetadataError);
    }
    ctx.emitDocumentLoad(doc);
    await ctx.updateComplete;
    if (!ctx.isCurrentEpoch(epoch)) return false;
    ctx.setupObserver(true);
    void ctx.renderer.renderThumbnails(
      ctx.renderRoot,
      doc,
      ctx.engine,
      ctx.getViewerState()?.rotation ?? 0,
    );
    void ctx.annotations
      .syncFromEngine(ctx.engine)
      .then(() => ctx.requestUpdate(), onMetadataError);
    if (doc.mimeType === "application/pdf") {
      void ctx.engine.verifySignatures().then((report: PdfSignatureReport) => {
        if (ctx.isCurrentEpoch(epoch)) ctx.patch({ signatureReport: report });
      }, onMetadataError);
    }
    return true;
  } catch (err) {
    if (!ctx.isCurrentEpoch(epoch)) return false;
    const cancelled = source instanceof Blob && options?.signal?.aborted;
    if (!cancelled && isInvalidPasswordError(err, ctx.getViewerState()?.errorCode)) {
      const passwordError =
        options?.password !== undefined ? getMessages(ctx.locale).ui.incorrectPassword : "";
      ctx.patch({
        passwordModalOpen: true,
        passwordError,
        pendingPasswordSource: { source, options },
      });
      return false;
    }
    ctx.patch({ loadFailure: { ...label, ...loadFailureReason(err), cancelled } });
    ctx.emitError(err);
    return false;
  }
}

export interface ViewerShortcutContext {
  host: HTMLElement & { hideBars?: boolean };
  event: KeyboardEvent;
  engine: VellumEngine;
  renderRoot: DocumentFragment | HTMLElement;
  hasDocument: boolean;
  annotations: AnnotationController;
  signatureModalOpen: boolean;
  searchOpen: boolean;
  emitMutation: (p: Promise<unknown>) => void;
  onCloseSignatureModal: () => void;
  onCloseSearch: () => void;
  onOpenSearch: () => Promise<boolean>;
  requestUpdate: () => void;
}

export function handleViewerHostKeyDown(ctx: ViewerShortcutContext): void {
  if (ctx.event.defaultPrevented || !isActiveViewerForShortcut(ctx.host, ctx.event)) return;
  if (!ctx.signatureModalOpen && ctx.event.key === "Escape" && !ctx.event.isComposing) {
    const hub = ctx.renderRoot.querySelector<VellumToolsHubElement>("vellum-tools-hub[open]");
    if (hub) {
      ctx.event.preventDefault();
      hub.close();
      hub.moreButton?.focus();
      return;
    }
  }
  dispatchViewerShortcut(
    ctx.event,
    createViewerKeyArgs(ctx.hasDocument, ctx.annotations, ctx.signatureModalOpen, ctx.searchOpen, {
      onOpenSearch: ctx.host.hideBars
        ? undefined
        : () => void openViewerSearch(ctx.renderRoot, ctx.onOpenSearch),
      onUndo: () => ctx.emitMutation(ctx.annotations.undo(ctx.engine)),
      onRedo: () => ctx.emitMutation(ctx.annotations.redo(ctx.engine)),
      onDeleteSelected: () => ctx.emitMutation(ctx.annotations.removeSelected(ctx.engine)),
      onCloseSignatureModal: ctx.onCloseSignatureModal,
      onCloseSearch: ctx.onCloseSearch,
      onResetSelection: () => {
        ctx.annotations.setTool("select");
        ctx.annotations.selectAnnotation(null);
        ctx.requestUpdate();
      },
    }),
  );
}

export {
  bindViewerHostListeners,
  closeViewerSignatureModal,
  createViewerAnnotHandlers,
  handleViewerAnnotEnd,
  handleViewerAnnotStart,
  setActiveViewerHost,
  unbindViewerHostListeners,
};

export function syncViewerObserver(
  renderRoot: DocumentFragment | HTMLElement,
  viewerState: ViewerState | undefined,
  engine: VellumEngine,
  renderer: ViewportRenderController,
  scrollSync: ViewportScrollSync,
  viewMode: ViewMode,
  forceRerender: boolean,
  onRequestUpdate: () => void,
  onPageChange: (page: number) => void,
): void {
  renderer.setupObserver(
    renderRoot,
    viewerState?.document ?? null,
    engine,
    onRequestUpdate,
    forceRerender,
  );
  const viewport = renderRoot.querySelector<HTMLElement>(".viewport");
  if (viewport && viewerState?.document) {
    scrollSync.setEnabled(viewMode !== "single");
    const docPages = viewerState.document.pages;
    const fallback = (scrollTop: number, clientHeight: number) =>
      estimatePageAtScrollTop(scrollTop, clientHeight, docPages, viewerState, viewMode);
    scrollSync.attach(
      viewport,
      (page) => {
        const current = engine.getState().currentPage;
        // Preserve even page selection when both pages of a facing spread are on screen (#535).
        if (page === current || (viewMode === "facing" && page % 2 === 1 && current === page + 1)) {
          return;
        }
        engine.setCurrentPage(page);
        renderer.thumbCenterPage = null;
        onPageChange(page);
        onRequestUpdate();
        const st = engine.getState();
        queueMicrotask(() => {
          renderer.syncThumbListToPage(renderRoot, st.document, engine, st.rotation, page);
        });
      },
      fallback,
    );
  }
}

export async function applyViewerRedactions(
  annotations: AnnotationController,
  engine: VellumEngine,
  setRedacting: (v: boolean) => void,
  onAfterChange: () => void,
  emitError: (err: unknown) => void,
): Promise<RedactionResult> {
  if (engine.getState?.().loading)
    return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
  setRedacting(true);
  try {
    const result = await annotations.applyPendingRedactions(engine);
    onAfterChange();
    return result;
  } catch (err) {
    emitError(err);
    throw err;
  } finally {
    setRedacting(false);
  }
}

export function triggerViewerRerender(
  renderer: ViewportRenderController,
  renderRoot: DocumentFragment | HTMLElement,
  engine: VellumEngine,
  viewerState: ViewerState | undefined,
  updateComplete: Promise<boolean>,
  setupObserver: (force: boolean) => void,
  viewMode: ViewMode = "continuous",
  align?: "fit",
): void {
  renderer.clearPageCache();
  void updateComplete.then(() => {
    const st = engine.getState();
    const doc = st.document;
    if (viewerState?.document && viewerState.document !== doc) return;
    const targetPage = st.currentPage || viewerState?.currentPage || 1;
    const viewport = renderRoot.querySelector<HTMLElement>(".viewport");
    if (viewport && doc && (viewMode !== "single" || align === "fit")) {
      const selector = `.page-slot[data-page="${targetPage - 1}"]`;
      const slot = renderRoot.querySelector<HTMLElement>(selector);
      if (slot && align === "fit") alignFittedPage(viewport, slot);
      viewport.scrollTop = slot
        ? Math.max(0, slot.offsetTop - VIEWPORT_PADDING_PX)
        : computePageScrollTop(targetPage, doc.pages, st.zoom, st.rotation, viewMode);
      engine.setCurrentPage(targetPage);
    }
    setupObserver(true);
    void renderer.renderThumbnails(renderRoot, doc, engine, st.rotation);
  });
}

function syncThumbAfterGoTo(
  renderRoot: DocumentFragment | HTMLElement,
  engine: VellumEngine,
  renderer: ViewportRenderController,
  current: number,
): void {
  renderRoot
    .querySelector<HTMLElement>(`.thumb-item[data-thumb-page="${current - 1}"]`)
    ?.scrollIntoView({ block: "nearest" });
  const st = engine.getState();
  if (st.document) void renderer.renderThumbnails(renderRoot, st.document, engine, st.rotation);
}

export function goToViewerPage(
  pageNumber: number,
  engine: VellumEngine,
  renderRoot: DocumentFragment | HTMLElement,
  renderer: ViewportRenderController,
  scrollSync: ViewportScrollSync,
  getCurrentPage: () => number,
  requestUpdate: () => void,
  emitPageChange: (page: number) => void,
  afterRender?: () => Promise<boolean>,
  onWindowChanged?: () => void,
  match?: SearchMatch,
): void {
  renderer.thumbCenterPage = null;
  engine.setCurrentPage(pageNumber);
  const current = getCurrentPage();
  scrollSync.lockTarget(
    current,
    match && (() => isMatchVisible(renderRoot, match, engine.getState().rotation)),
  );
  emitPageChange(current);
  const scroll = () => {
    const { rotation } = engine.getState();
    if (!match || !scrollToMatch(renderRoot, match, rotation))
      scrollToPageSlot(renderRoot, current);
  };
  const targetSlot = renderRoot.querySelector(`.page-slot[data-page="${current - 1}"]`);
  if (targetSlot && !afterRender) {
    scroll();
    renderer.renderPageNow(renderRoot, current - 1, engine, requestUpdate);
    renderer.renderVisibleSlots(renderRoot, engine, requestUpdate);
    syncThumbAfterGoTo(renderRoot, engine, renderer, current);
    return;
  }
  requestUpdate();
  void (afterRender?.() ?? Promise.resolve(true)).then(() => {
    onWindowChanged?.();
    scroll();
    renderer.renderPageNow(renderRoot, current - 1, engine, requestUpdate);
    renderer.renderVisibleSlots(renderRoot, engine, requestUpdate);
    syncThumbAfterGoTo(renderRoot, engine, renderer, current);
  });
}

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

export { scheduleViewerDisconnectDispose } from "./viewer-reconnect.js";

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
