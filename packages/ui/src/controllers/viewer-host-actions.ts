import {
  type DocumentSource,
  getMessages,
  type LoadDocumentOptions,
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
import type { SearchController } from "./search-controller.js";
import type { UiCustomizationRegistry } from "./ui-customization.js";
import { createViewerShellActions, type ViewerShellActions } from "./viewer-actions.js";
import { closeViewerSignatureModal, createViewerAnnotHandlers } from "./viewer-annot-lifecycle.js";
import { buildViewerPropsFromState } from "./viewer-shell-props.js";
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
  passwordModalOpen: boolean;
  passwordError: string;
  redacting: boolean;
  viewMode: ViewMode;
  theme: "light" | "dark";
  disabledElements: string[];
  uiCustomization: UiCustomizationRegistry;
  renderer: ViewportRenderController;
  search: SearchController;
  annotations: AnnotationController;
  engine: VellumEngine;
  requestUpdate: () => void;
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
      passwordModalOpen: s.passwordModalOpen,
      passwordError: s.passwordError,
      redacting: s.redacting,
      viewMode: s.viewMode,
      theme: s.theme,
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
    ui(): { sidebarOpen: boolean; searchOpen: boolean; theme: "light" | "dark" };
    signaturePanelOpen(): boolean;
    pendingPasswordSource(): { source: DocumentSource; options?: LoadDocumentOptions } | null;
    patch(n: Record<string, unknown>): void;
    runPageMutation(op: () => Promise<unknown>): Promise<void>;
    refreshAfterChange(): void;
    triggerRerender(): void;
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
    emitError: get.emitError,
    emitMutation: get.emitMutation,
    requestUpdate: () => el.requestUpdate(),
  });
}

export interface ViewerHostDelegates {
  el: EventTarget & { renderRoot: DocumentFragment | HTMLElement; locale: VellumLocale };
  getEngine(): VellumEngine;
  getViewerState(): ViewerState;
  getUi(): { sidebarOpen: boolean; searchOpen: boolean; theme: "light" | "dark" };
  getSignaturePanelOpen(): boolean;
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
  triggerRerender(): void;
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
    submitPassword: (p) => {
      const pending = d.getPendingPasswordSource();
      if (!pending) return;
      void d.loadDocument(pending.source, { ...pending.options, password: p });
    },
    cancelPassword: () =>
      d.patch({ passwordModalOpen: false, passwordError: "", pendingPasswordSource: null }),
    requestUpdate: d.requestUpdate,
  });
}
