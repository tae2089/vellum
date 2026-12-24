import {
  type AnnotationPoint,
  type DocumentInfo,
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type PdfSignatureReport,
  type RedactionResult,
  VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import type { ViewMode } from "../components/viewer-toolbar.js";
import { estimatePageAtScrollTop } from "../components/viewer-viewport.js";
import type { AnnotationController } from "./annotation-controller.js";
import {
  clearActiveViewerHost,
  dispatchViewerShortcut,
  isActiveViewerForShortcut,
  setActiveViewerHost,
} from "./keyboard-controller.js";
import { focusViewerSearch } from "./viewer-actions.js";
import { createViewerKeyArgs, isInvalidPasswordError } from "./viewer-shell-props.js";
import { scrollToPageSlot } from "./viewport-dom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";
import type { ViewportScrollSync } from "./viewport-scroll.js";

export function createViewerEngine(opts: {
  assetsPath: string;
  customFontUrl: string;
  disableBrowserFontSubstitution: boolean;
  locale: VellumLocale;
}): VellumEngine {
  return new VellumEngine({
    assetsPath: opts.assetsPath,
    customFontUrl: opts.customFontUrl || undefined,
    disableBrowserFontSubstitution: opts.disableBrowserFontSubstitution,
    locale: opts.locale,
  });
}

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
): Promise<void> {
  const epoch = ctx.getEpoch();
  ctx.resetCaches();
  try {
    const doc = await ctx.engine.load(source, options);
    if (!ctx.isCurrentEpoch(epoch)) return;
    ctx.patch({ passwordModalOpen: false, passwordError: "", pendingPasswordSource: null });
    ctx.emitDocumentLoad(doc);
    await ctx.updateComplete;
    if (!ctx.isCurrentEpoch(epoch)) return;
    ctx.setupObserver(true);
    void ctx.renderer.renderThumbnails(
      ctx.renderRoot,
      doc,
      ctx.engine,
      ctx.getViewerState()?.rotation ?? 0,
    );
    void ctx.annotations.syncFromEngine(ctx.engine).then(() => ctx.requestUpdate());
    if (doc.mimeType === "application/pdf") {
      void ctx.engine.verifySignatures().then((report: PdfSignatureReport) => {
        if (ctx.isCurrentEpoch(epoch)) ctx.patch({ signatureReport: report });
      });
    }
  } catch (err) {
    if (!ctx.isCurrentEpoch(epoch)) return;
    if (isInvalidPasswordError(err, ctx.getViewerState()?.errorCode)) {
      const passwordError =
        options?.password !== undefined ? getMessages(ctx.locale).ui.incorrectPassword : "";
      ctx.patch({
        passwordModalOpen: true,
        passwordError,
        pendingPasswordSource: { source, options },
      });
      return;
    }
    ctx.emitError(err);
  }
}

export interface ViewerShortcutContext {
  host: HTMLElement;
  event: KeyboardEvent;
  engine: VellumEngine;
  renderRoot: DocumentFragment | HTMLElement;
  hasDocument: boolean;
  annotations: AnnotationController;
  signatureModalOpen: boolean;
  searchOpen: boolean;
  updateComplete: Promise<boolean>;
  emitMutation: (p: Promise<unknown>) => void;
  onCloseSignatureModal: () => void;
  onCloseSearch: () => void;
  onOpenSearch: () => void;
  requestUpdate: () => void;
}

export function handleViewerHostKeyDown(ctx: ViewerShortcutContext): void {
  if (!isActiveViewerForShortcut(ctx.host, ctx.event)) return;
  dispatchViewerShortcut(
    ctx.event,
    createViewerKeyArgs(ctx.hasDocument, ctx.annotations, ctx.signatureModalOpen, ctx.searchOpen, {
      onOpenSearch: () => {
        ctx.onOpenSearch();
        void ctx.updateComplete.then(() => focusViewerSearch(ctx.renderRoot));
      },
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

export function createViewerAnnotHandlers(deps: {
  annotations: AnnotationController;
  getEngine: () => VellumEngine;
  getViewerState: () => ViewerState | undefined;
  getLocale: () => VellumLocale;
  emitMutation: (p: Promise<unknown>) => void;
  requestUpdate: () => void;
}) {
  const { annotations, getEngine, getViewerState, getLocale, emitMutation, requestUpdate } = deps;
  return {
    handleAnnotStart: (pageIndex: number, point: AnnotationPoint) =>
      handleViewerAnnotStart(
        annotations,
        getEngine(),
        pageIndex,
        point,
        getViewerState(),
        getLocale(),
        emitMutation,
        requestUpdate,
      ),
    handleAnnotEnd: () =>
      handleViewerAnnotEnd(annotations, getEngine(), emitMutation, requestUpdate),
  };
}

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
        if (page === viewerState?.currentPage) return;
        engine.setCurrentPage(page);
        onPageChange(page);
      },
      fallback,
    );
  }
}

export function handleViewerAnnotStart(
  annotations: AnnotationController,
  engine: VellumEngine,
  pageIndex: number,
  point: AnnotationPoint,
  viewerState: ViewerState | undefined,
  locale: VellumLocale,
  emitMutation: (p: Promise<unknown>) => void,
  requestUpdate: () => void,
): void {
  const note = annotations.startDraft(
    pageIndex,
    point,
    viewerState?.rotation ?? 0,
    getMessages(locale).ui.note,
  );
  if (note) emitMutation(annotations.addAnnotation(engine, note));
  else requestUpdate();
}

export function handleViewerAnnotEnd(
  annotations: AnnotationController,
  engine: VellumEngine,
  emitMutation: (p: Promise<unknown>) => void,
  requestUpdate: () => void,
): void {
  const created = annotations.finishDraft();
  requestUpdate();
  if (created) emitMutation(annotations.addAnnotation(engine, created));
}

export async function applyViewerRedactions(
  annotations: AnnotationController,
  engine: VellumEngine,
  setRedacting: (v: boolean) => void,
  onAfterChange: () => void,
  emitError: (err: unknown) => void,
): Promise<RedactionResult> {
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
): void {
  renderer.clearPageCache();
  void updateComplete.then(() => {
    setupObserver(true);
    void renderer.renderThumbnails(
      renderRoot,
      viewerState?.document ?? null,
      engine,
      viewerState?.rotation ?? 0,
    );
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
): void {
  renderer.thumbCenterPage = null;
  engine.setCurrentPage(pageNumber);
  const current = getCurrentPage();
  scrollSync.lockTarget(current);
  emitPageChange(current);
  const targetSlot = renderRoot.querySelector(`.page-slot[data-page="${current - 1}"]`);
  if (targetSlot && !afterRender) {
    scrollToPageSlot(renderRoot, current);
    renderer.renderPageNow(renderRoot, current - 1, engine, requestUpdate);
    syncThumbAfterGoTo(renderRoot, engine, renderer, current);
    return;
  }
  requestUpdate();
  void (afterRender?.() ?? Promise.resolve(true)).then(() => {
    onWindowChanged?.();
    scrollToPageSlot(renderRoot, current);
    renderer.renderPageNow(renderRoot, current - 1, engine, requestUpdate);
    syncThumbAfterGoTo(renderRoot, engine, renderer, current);
  });
}

export function closeViewerSignatureModal(
  annotations: AnnotationController,
  patch: (next: Record<string, unknown>) => void,
  requestUpdate: () => void,
): void {
  patch({ signatureModalOpen: false });
  if (annotations.tool === "signature" && !annotations.pendingSignatureDataUrl) {
    annotations.setTool("select");
  }
  requestUpdate();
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
  }
}

export function bindViewerHostListeners(
  host: HTMLElement,
  onActivate: () => void,
  onKeyDown: (e: KeyboardEvent) => void,
): void {
  host.addEventListener("pointerdown", onActivate);
  host.addEventListener("focusin", onActivate);
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);
}

export function unbindViewerHostListeners(
  host: HTMLElement,
  onActivate: () => void,
  onKeyDown: (e: KeyboardEvent) => void,
): void {
  host.removeEventListener("pointerdown", onActivate);
  host.removeEventListener("focusin", onActivate);
  clearActiveViewerHost(host);
  if (typeof window !== "undefined") window.removeEventListener("keydown", onKeyDown);
}

export { setActiveViewerHost };

export function resetViewerCaches(
  renderer: ViewportRenderController,
  search: { clear: () => void },
  annotations: AnnotationController,
  patch: (next: Record<string, unknown>) => void,
): void {
  renderer.reset();
  search.clear();
  annotations.reset();
  patch({ signatureReport: null, signaturePanelOpen: false });
}

export function handleViewerSrcChange(
  src: string,
  prevSrc: unknown,
  initialSrcLoadedInConnect: string | null,
  clearInitial: () => void,
  loadDoc: (src: string) => void,
  clearDoc: () => void,
): void {
  clearInitial();
  if (src && src === initialSrcLoadedInConnect) return;
  if (src) {
    loadDoc(src);
  } else if (typeof prevSrc === "string" && prevSrc.length > 0) {
    // Only clear when transitioning from a non-empty src; initial empty mount
    // must not cancel an imperative loadDocument() call made before updateComplete (#306).
    clearDoc();
  }
}
