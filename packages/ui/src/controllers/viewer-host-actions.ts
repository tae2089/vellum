import {
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
  type PdfAttachment,
  type PdfLayer,
  type PdfSignatureReport,
  type RedactionResult,
  type SaveDocumentOptions,
  type VellumEngine,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import type { SidebarTab } from "../components/viewer-sidebar.js";
import type { ViewMode } from "../components/viewer-toolbar.js";
import type { AnnotationController } from "./annotation-controller.js";
import { formatLoadErrorNotice, type LoadFailure } from "./load-failure.js";
import type { SearchController } from "./search-controller.js";
import type { UiCustomizationRegistry } from "./ui-customization.js";
import {
  createViewerShellActions,
  type EncryptNotice,
  type ViewerShellActions,
} from "./viewer-actions.js";
import { closeViewerSignatureModal, createViewerAnnotHandlers } from "./viewer-annot-lifecycle.js";
import { buildViewerPropsFromState } from "./viewer-shell-props.js";
import { restoreSearchFocus } from "./viewport-dom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";

export interface ViewerRenderSnapshot {
  viewerState: ViewerState;
  locale: VellumLocale;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  searchOpen: boolean;
  signatureModalOpen: boolean;
  signatureReport: PdfSignatureReport | null;
  signaturePanelOpen: boolean;
  pdfLayers: PdfLayer[];
  pdfAttachments: PdfAttachment[];
  encryptStatus: string;
  encryptError: string;
  passwordModalOpen: boolean;
  passwordError: string;
  loadErrorNotice: string | null;
  clearLoadError: () => void;
  replyDrafts: Map<string, string>;
  warningsExpanded: boolean;
  warningsDismissed: boolean;
  redacting: boolean;
  viewMode: ViewMode;
  theme: "light" | "dark" | "high-contrast";
  fileAccept?: string;
  disabledElements: string[];
  uiCustomization: UiCustomizationRegistry;
  renderer: ViewportRenderController;
  search: SearchController;
  annotations: AnnotationController;
  engine: VellumEngine;
  requestUpdate: () => void;
}

export function buildViewerSnapshotFromElement(
  el: { locale: VellumLocale; encryptNotice: EncryptNotice },
  deps: Pick<
    ViewerRenderSnapshot,
    "renderer" | "search" | "annotations" | "engine" | "uiCustomization" | "requestUpdate"
  >,
): ViewerRenderSnapshot {
  const v = el as Record<string, unknown>;
  const { locale, encryptNotice: key } = el;
  const ui = getMessages(locale).ui;
  return {
    viewerState: v.viewerState as ViewerState,
    locale,
    sidebarOpen: v.sidebarOpen as boolean,
    sidebarTab: v.sidebarTab as SidebarTab,
    searchOpen: v.searchOpen as boolean,
    signatureModalOpen: v.signatureModalOpen as boolean,
    signatureReport: v.signatureReport as PdfSignatureReport | null,
    signaturePanelOpen: v.signaturePanelOpen as boolean,
    pdfLayers: v.pdfLayers as PdfLayer[],
    pdfAttachments: v.pdfAttachments as PdfAttachment[],
    encryptStatus: key === "encryptSaveSuccess" ? ui[key] : "",
    encryptError: key && key !== "encryptSaveSuccess" ? ui[key] : "",
    passwordModalOpen: v.passwordModalOpen as boolean,
    passwordError: v.passwordError as string,
    loadErrorNotice: formatLoadErrorNotice(locale, v.loadFailure as LoadFailure | null),
    clearLoadError: () => {
      v.loadFailure = null;
      deps.requestUpdate();
    },
    replyDrafts: v.replyDrafts as Map<string, string>,
    warningsExpanded: v.warningsExpanded as boolean,
    warningsDismissed: v.warningsDismissed as boolean,
    redacting: v.redacting as boolean,
    viewMode: v.viewMode as ViewMode,
    theme: v.theme as "light" | "dark" | "high-contrast",
    fileAccept: v.fileAccept as string | undefined,
    disabledElements: v.disabledElements as string[],
    ...deps,
  };
}

/** Builds `loadViewerDocument` context from element state and callbacks to keep `vellum-viewer.ts` concise. */
export function buildLoadDocContext(
  engine: VellumEngine,
  renderRoot: DocumentFragment | HTMLElement,
  renderer: ViewportRenderController,
  annotations: AnnotationController,
  locale: VellumLocale,
  epoch: number,
  getLoadEpoch: () => number,
  getViewerState: () => ViewerState | undefined,
  updateComplete: Promise<boolean>,
  resetCaches: () => void,
  setupObserver: (f: boolean) => void,
  patch: (n: Record<string, unknown>) => void,
  emitDoc: (d: unknown) => void,
  emitError: (e: unknown) => void,
  requestUpdate: () => void,
) {
  return {
    engine,
    renderRoot,
    renderer,
    annotations,
    locale,
    getEpoch: () => epoch,
    isCurrentEpoch: (e: number) => e === getLoadEpoch(),
    getViewerState,
    updateComplete,
    resetCaches,
    setupObserver,
    patch,
    emitDocumentLoad: emitDoc,
    emitError,
    requestUpdate,
  };
}

/** Binds `handleViewerHostKeyDown` for a viewer element to keep `vellum-viewer.ts` well under 400 lines. */
export function buildKeyDownContext(
  host: HTMLElement,
  event: KeyboardEvent,
  engine: VellumEngine,
  renderRoot: DocumentFragment | HTMLElement,
  hasDocument: boolean,
  annotations: AnnotationController,
  signatureModalOpen: boolean,
  searchOpen: boolean,
  updateComplete: Promise<boolean>,
  search: SearchController,
  patch: (n: Record<string, unknown>) => void,
  emitMutation: (p: Promise<unknown>) => void,
  requestUpdate: () => void,
) {
  return {
    host,
    event,
    engine,
    renderRoot,
    hasDocument,
    annotations,
    signatureModalOpen,
    searchOpen,
    updateComplete,
    emitMutation,
    onOpenSearch: () => patch({ searchOpen: true }),
    onCloseSignatureModal: () => closeViewerSignatureModal(annotations, patch, requestUpdate),
    onCloseSearch: () => {
      if (event.composedPath().includes(host)) restoreSearchFocus(renderRoot);
      patch({ searchOpen: false });
      search.clear();
    },
    requestUpdate,
  };
}

export function buildHostShellProps(s: ViewerRenderSnapshot, actions: ViewerShellActions) {
  return buildViewerPropsFromState(
    {
      viewerState: s.viewerState,
      messages: getMessages(s.locale).ui,
      sidebarOpen: s.sidebarOpen,
      sidebarTab: s.sidebarTab,
      thumbWindowCenterPage: s.renderer.thumbCenterPage,
      searchOpen: s.searchOpen,
      signatureModalOpen: s.signatureModalOpen,
      signatureReport: s.signatureReport,
      signaturePanelOpen: s.signaturePanelOpen,
      pdfLayers: s.pdfLayers,
      pdfAttachments: s.pdfAttachments,
      encryptStatus: s.encryptStatus,
      encryptError: s.encryptError,
      passwordModalOpen: s.passwordModalOpen,
      passwordError: s.passwordError,
      loadErrorNotice: s.loadErrorNotice,
      replyDrafts: s.replyDrafts,
      onDismissLoadError: s.clearLoadError,
      onReplyDraftChange: (parentId: string, value: string) => {
        if (value) s.replyDrafts.set(parentId, value);
        else s.replyDrafts.delete(parentId);
      },
      locale: s.locale,
      warningsExpanded: s.warningsExpanded,
      warningsDismissed: s.warningsDismissed,
      redacting: s.redacting,
      viewMode: s.viewMode,
      theme: s.theme,
      fileAccept: s.fileAccept,
      disabledElements: s.disabledElements,
      customHeaderItems: s.uiCustomization.getHeaderItems(),
      activeCustomPanel: s.uiCustomization.getActivePanel(),
      onCloseCustomPanel: () => {
        s.uiCustomization.activeCustomPanelId = null;
        s.requestUpdate();
      },
      pageTexts: s.renderer.pageTexts,
      pageFormFields: s.renderer.pageFormFields,
      pageLinks: s.renderer.pageLinks,
      search: s.search,
      annotations: s.annotations,
      engine: s.engine,
    },
    actions,
  );
}

/** Convenience wrapper binding element lifecycle methods into `createHostShellActions`. */
export function wireViewerElement(
  el: EventTarget & {
    renderRoot: DocumentFragment | HTMLElement;
    locale: VellumLocale;
    loadDocument(s: DocumentSource, o?: LoadDocumentOptions): Promise<void>;
    mergeDocument(s: DocumentSource): Promise<void>;
    extractPages(i: number[]): Promise<Uint8Array>;
    saveDocument(o?: SaveDocumentOptions): Promise<Uint8Array>;
    exportXfdf(): Promise<string>;
    importXfdf(x: string): Promise<number>;
    applyRedactions(): Promise<RedactionResult>;
    goToPage(p: number): void;
    requestUpdate(): void;
  },
  get: {
    renderer: ViewportRenderController;
    search: SearchController;
    annotations: AnnotationController;
    engine(): VellumEngine;
    viewerState(): ViewerState;
    ui(): { sidebarOpen: boolean; searchOpen: boolean; theme: "light" | "dark" | "high-contrast" };
    signaturePanelOpen(): boolean;
    pdfLayers(): PdfLayer[];
    pendingPasswordSource(): { source: DocumentSource; options?: LoadDocumentOptions } | null;
    patch(n: Record<string, unknown>): void;
    runPageMutation(op: () => Promise<unknown>): Promise<void>;
    refreshAfterChange(): void;
    triggerRerender(align?: "fit"): void;
    emitError(err: unknown): void;
    emitMutation(p: Promise<unknown>): void;
  },
): ViewerShellActions {
  return createHostShellActions({
    el,
    getEngine: get.engine,
    getViewerState: get.viewerState,
    getUi: get.ui,
    getSignaturePanelOpen: get.signaturePanelOpen,
    getWarningsExpanded: () =>
      Boolean((el as unknown as { warningsExpanded?: boolean }).warningsExpanded),
    getPdfLayers: get.pdfLayers,
    getPendingPasswordSource: get.pendingPasswordSource,
    patch: get.patch,
    renderer: get.renderer,
    search: get.search,
    annotations: get.annotations,
    loadDocument: (s, o) => el.loadDocument(s, o),
    mergeDocument: (s) => el.mergeDocument(s),
    extractPages: (i) => el.extractPages(i),
    saveDocument: (o) => el.saveDocument(o),
    exportXfdf: () => el.exportXfdf(),
    importXfdf: (x) => el.importXfdf(x),
    applyRedactions: () => el.applyRedactions(),
    goToPage: (p) => el.goToPage(p),
    runPageMutation: get.runPageMutation,
    refreshAfterChange: get.refreshAfterChange,
    triggerRerender: get.triggerRerender,
    setZoomAnchored: (z) =>
      (el as unknown as { setZoomAnchored?: (z: number) => void }).setZoomAnchored?.(z),
    emitError: get.emitError,
    emitMutation: get.emitMutation,
    requestUpdate: () => el.requestUpdate(),
  });
}

export interface ViewerHostDelegates {
  el: EventTarget & { renderRoot: DocumentFragment | HTMLElement; locale: VellumLocale };
  getEngine(): VellumEngine;
  getViewerState(): ViewerState;
  getUi(): { sidebarOpen: boolean; searchOpen: boolean; theme: "light" | "dark" | "high-contrast" };
  getSignaturePanelOpen(): boolean;
  getWarningsExpanded(): boolean;
  getPdfLayers(): PdfLayer[];
  getPendingPasswordSource(): { source: DocumentSource; options?: LoadDocumentOptions } | null;
  patch(next: Record<string, unknown>): void;
  renderer: ViewportRenderController;
  search: SearchController;
  annotations: AnnotationController;
  loadDocument(source: DocumentSource, options?: LoadDocumentOptions): Promise<void>;
  mergeDocument(source: DocumentSource): Promise<void>;
  extractPages(indices: number[]): Promise<Uint8Array>;
  saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array>;
  exportXfdf(): Promise<string>;
  importXfdf(xml: string): Promise<number>;
  applyRedactions(): Promise<RedactionResult>;
  goToPage(page: number): void;
  runPageMutation(op: () => Promise<unknown>): Promise<void>;
  refreshAfterChange(): void;
  triggerRerender(align?: "fit"): void;
  setZoomAnchored(zoom: number): void;
  emitError(err: unknown): void;
  emitMutation(p: Promise<unknown>): void;
  requestUpdate(): void;
}

export function createHostShellActions(d: ViewerHostDelegates): ViewerShellActions {
  return createViewerShellActions({
    host: d.el,
    renderRoot: () => d.el.renderRoot,
    getEngine: d.getEngine,
    getViewerState: d.getViewerState,
    getUi: d.getUi,
    getPdfLayers: d.getPdfLayers,
    patch: d.patch,
    renderer: d.renderer,
    search: d.search,
    annotations: d.annotations,
    loadDocument: d.loadDocument,
    mergeDocument: d.mergeDocument,
    extractPages: d.extractPages,
    saveDocument: d.saveDocument,
    exportXfdf: d.exportXfdf,
    importXfdf: d.importXfdf,
    applyRedactions: d.applyRedactions,
    goToPage: d.goToPage,
    runPageMutation: d.runPageMutation,
    refreshAfterChange: d.refreshAfterChange,
    triggerRerender: d.triggerRerender,
    setZoomAnchored: d.setZoomAnchored,
    emitError: d.emitError,
    emitMutation: d.emitMutation,
    ...createViewerAnnotHandlers({
      annotations: d.annotations,
      getEngine: d.getEngine,
      getViewerState: d.getViewerState,
      getLocale: () => d.el.locale,
      emitMutation: d.emitMutation,
      requestUpdate: d.requestUpdate,
    }),
    closeSignatureModal: () => closeViewerSignatureModal(d.annotations, d.patch, d.requestUpdate),
    toggleSignaturePanel: () => d.patch({ signaturePanelOpen: !d.getSignaturePanelOpen() }),
    closeSignaturePanel: () => d.patch({ signaturePanelOpen: false }),
    onToggleWarnings: () => d.patch({ warningsExpanded: !d.getWarningsExpanded() }),
    onDismissWarnings: () => d.patch({ warningsDismissed: true }),
    submitPassword: (p) => {
      const pending = d.getPendingPasswordSource();
      if (!pending) return;
      void d.loadDocument(pending.source, { ...pending.options, password: p });
    },
    cancelPassword: () => {
      d.patch({ passwordModalOpen: false, passwordError: "", pendingPasswordSource: null });
      if (!d.getEngine().getState().loaded) d.getEngine().clear();
    },
    requestUpdate: d.requestUpdate,
  });
}

export function createViewerDisconnectCallbacks(
  el: HTMLElement & {
    pendingDisconnectDispose: boolean;
    disposedWithDoc: boolean;
    viewerState: ViewerState;
  },
  disposeRuntime: () => void,
  emitClosed: () => void,
) {
  return {
    isConnected: () => el.isConnected,
    hasDocument: () => Boolean(el.viewerState?.document),
    onDispose: disposeRuntime,
    onDocumentClosed: emitClosed,
    markPending: (v: boolean) => {
      el.pendingDisconnectDispose = v;
    },
    markDisposedWithDoc: (v: boolean) => {
      el.disposedWithDoc = v;
    },
  };
}
