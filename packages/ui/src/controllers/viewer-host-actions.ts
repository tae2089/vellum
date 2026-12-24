import type {
  DocumentSource,
  LoadDocumentOptions,
  RedactionResult,
  SaveDocumentOptions,
  VellumEngine,
  VellumLocale,
  ViewerState,
} from "@vellum/core";
import type { AnnotationController } from "./annotation-controller.js";
import type { SearchController } from "./search-controller.js";
import { createViewerShellActions, type ViewerShellActions } from "./viewer-actions.js";
import { closeViewerSignatureModal, createViewerAnnotHandlers } from "./viewer-annot-lifecycle.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";

export interface ViewerElementActionHost extends EventTarget {
  renderRoot: DocumentFragment | HTMLElement;
  locale: VellumLocale;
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

export function createHostShellActions(host: ViewerElementActionHost): ViewerShellActions {
  return createViewerShellActions({
    host,
    renderRoot: () => host.renderRoot,
    getEngine: () => host.getEngine(),
    getViewerState: () => host.getViewerState(),
    getUi: () => host.getUi(),
    patch: (next) => host.patch(next),
    renderer: host.renderer,
    search: host.search,
    annotations: host.annotations,
    loadDocument: (s, o) => host.loadDocument(s, o),
    mergeDocument: (s) => host.mergeDocument(s),
    extractPages: (i) => host.extractPages(i),
    saveDocument: (o) => host.saveDocument(o),
    exportXfdf: () => host.exportXfdf(),
    importXfdf: (x) => host.importXfdf(x),
    applyRedactions: () => host.applyRedactions(),
    goToPage: (p) => host.goToPage(p),
    runPageMutation: (op) => host.runPageMutation(op),
    refreshAfterChange: () => host.refreshAfterChange(),
    triggerRerender: () => host.triggerRerender(),
    emitError: (e) => host.emitError(e),
    emitMutation: (p) => host.emitMutation(p),
    ...createViewerAnnotHandlers({
      annotations: host.annotations,
      getEngine: () => host.getEngine(),
      getViewerState: () => host.getViewerState(),
      getLocale: () => host.locale,
      emitMutation: (p) => host.emitMutation(p),
      requestUpdate: () => host.requestUpdate(),
    }),
    closeSignatureModal: () =>
      closeViewerSignatureModal(
        host.annotations,
        (n) => host.patch(n),
        () => host.requestUpdate(),
      ),
    toggleSignaturePanel: () => host.patch({ signaturePanelOpen: !host.getSignaturePanelOpen() }),
    closeSignaturePanel: () => host.patch({ signaturePanelOpen: false }),
    submitPassword: (p) => {
      const pending = host.getPendingPasswordSource();
      if (!pending) return;
      void host.loadDocument(pending.source, { ...pending.options, password: p });
    },
    cancelPassword: () =>
      host.patch({ passwordModalOpen: false, passwordError: "", pendingPasswordSource: null }),
    requestUpdate: () => host.requestUpdate(),
  });
}
