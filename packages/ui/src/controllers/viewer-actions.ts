import {
  type AnnotationPoint,
  type DocumentSource,
  formatErrorMessage,
  getMessages,
  type PdfLayer,
  type SaveDocumentOptions,
  type SearchMatch,
  type VellumEngine,
  VellumError,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import { createReviewMutationHandlers } from "../components/annotation-review-actions.js";
import type { SidebarTab } from "../components/viewer-sidebar.js";
import type { ViewerToolsState, ViewMode } from "../components/viewer-toolbar.js";
import type { AnnotationController } from "./annotation-controller.js";
import { dispatchXfdfExport, pickViewerFile, runPdfSave } from "./document-io.js";
import type { SearchController } from "./search-controller.js";
import { focusThumbnail } from "./thumbnail-navigation.js";
import { viewerPermissions } from "./viewer-permissions.js";
import type { ViewerShellHost } from "./viewer-shell-props.js";
import { computeFitZoom, openViewerSearch, restoreSearchFocus } from "./viewport-dom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";

export type EncryptNotice =
  "encryptSaveSuccess" | "encryptPasswordRequired" | "encryptSaveFailed" | null;

export type ViewerUiPatch = Partial<{
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  searchOpen: boolean;
  signatureModalOpen: boolean;
  signaturePanelOpen: boolean;
  passwordModalOpen: boolean;
  passwordError: string;
  encryptNotice: EncryptNotice;
  pdfLayers: PdfLayer[];
  redacting: boolean;
  viewMode: ViewMode;
  theme: "light" | "dark" | "high-contrast";
}>;

export interface ViewerActionContext {
  host: EventTarget & {
    locale?: VellumLocale;
    disableForms?: boolean;
    respectPermissions?: boolean;
    genericDownloadNames?: boolean;
    viewerState?: ViewerState;
    readOnly?: boolean;
    pdfLayerLimitExceeded?: boolean;
    readonly updateComplete?: Promise<boolean>;
  };
  renderRoot: () => DocumentFragment | HTMLElement;
  getEngine: () => VellumEngine;
  getViewerState: () => ViewerState;
  getPdfLayers?: () => PdfLayer[];
  getUi: () => {
    sidebarOpen: boolean;
    searchOpen: boolean;
    theme: "light" | "dark" | "high-contrast";
  };
  patch: (next: ViewerUiPatch) => void;
  renderer: ViewportRenderController;
  search: SearchController;
  annotations: AnnotationController;
  loadDocument: (source: DocumentSource, options?: { password?: string }) => Promise<void>;
  mergeDocument: (source: DocumentSource) => Promise<void>;
  extractPages: (indices: number[]) => Promise<Uint8Array>;
  saveDocument: (options?: SaveDocumentOptions) => Promise<Uint8Array>;
  exportXfdf: () => Promise<string>;
  importXfdf: (xml: string) => Promise<number>;
  applyRedactions: () => Promise<unknown>;
  goToPage: (pageNumber: number) => void;
  goToMatch?: (match: SearchMatch) => void;
  runPageMutation: (op: () => Promise<unknown>) => Promise<void>;
  refreshAfterChange: () => void;
  triggerRerender: (align?: "fit") => void;
  setZoomAnchored?: (zoom: number) => void;
  emitError: (err: unknown) => void;
  emitMutation: (promise: Promise<unknown>) => void;
  handleAnnotStart: (pageIndex: number, point: AnnotationPoint, pressure?: number) => void;
  handleAnnotEnd: (cancelled?: boolean) => void;
  closeSignatureModal: () => void;
  toggleSignaturePanel: () => void;
  closeSignaturePanel: () => void;
  onToggleWarnings: () => void;
  onDismissWarnings: () => void;
  submitPassword: (password: string) => void;
  cancelPassword: () => void;
  requestUpdate: () => void;
}

export type ViewerShellActions = Omit<
  ViewerShellHost,
  | "viewerState"
  | "messages"
  | "sidebarOpen"
  | "sidebarTab"
  | "thumbWindowCenterPage"
  | "searchOpen"
  | "signatureModalOpen"
  | "signatureReport"
  | "signaturePanelOpen"
  | keyof ViewerToolsState
  | "passwordModalOpen"
  | "passwordError"
  | "redacting"
  | "viewMode"
  | "theme"
  | "disabledElements"
  | "customHeaderItems"
  | "activeCustomPanel"
  | "onCloseCustomPanel"
  | "pageTexts"
  | "pageFormFields"
  | "pageLinks"
  | "search"
  | "annotations"
  | "engine"
>;

async function saveWithSignaturePrompt(
  ctx: ViewerActionContext,
  opts?: SaveDocumentOptions,
): Promise<Uint8Array> {
  try {
    return await ctx.saveDocument(opts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("allowBreakingSignatures")) throw err;
    const confirmMsg = getMessages(ctx.host.locale).ui.signedSaveConfirm;
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      if (window.confirm(confirmMsg)) {
        return ctx.saveDocument({ ...opts, allowBreakingSignatures: true });
      }
    }
    throw err;
  }
}

export function createViewerShellActions(ctx: ViewerActionContext): ViewerShellActions {
  const ui = () => getMessages(ctx.host.locale).ui;
  const editBlocked = () =>
    (ctx.host.readOnly ?? ctx.annotations.permissions?.readOnly) ||
    !viewerPermissions(ctx.host).canModify;
  const runToolbarMutation = async (mutate: () => Promise<void>) => {
    if (editBlocked()) return;
    try {
      await mutate();
    } catch {
      // The viewer already emitted viewer-error. Toolbar clicks have no awaiting caller.
    }
  };
  const focusMatch = (m: SearchMatch | null) => {
    if (!m) return;
    if (ctx.goToMatch) ctx.goToMatch(m);
    else ctx.goToPage(m.pageIndex + 1);
  };
  const applyZoom = (zoom: number) => {
    if (ctx.setZoomAnchored) ctx.setZoomAnchored(zoom);
    else {
      ctx.getEngine().setZoom(zoom);
      ctx.triggerRerender();
    }
  };
  const fit = (mode: "width" | "page") => {
    const st = ctx.getViewerState();
    if (!st?.document) return;
    const { pages } = st.document;
    const zoom = computeFitZoom(ctx.renderRoot(), pages, st.currentPage - 1, st.rotation, mode);
    if (zoom === null) return;
    // Fitting should bring the current page back into view, even after scrolling
    // down a magnified page. Normal zoom keeps the pointer/viewport anchor.
    ctx.getEngine().setZoom(zoom);
    ctx.triggerRerender("fit");
  };
  const save = (generic?: boolean, opts?: SaveDocumentOptions) =>
    void runPdfSave(
      ctx,
      () => saveWithSignaturePrompt(ctx, opts),
      opts?.flatten ? "flattened" : "edited",
      ctx.emitError,
      generic,
    );
  // Every change publishes a new array. A later failure must skip rejected optimistic states.
  const rejectedLayers = new WeakMap<PdfLayer[], PdfLayer[]>();
  const layerEditBlocked = () => ctx.host.pdfLayerLimitExceeded || editBlocked();
  const applyLayers = async (nextLayers: PdfLayer[]) => {
    if (layerEditBlocked()) return;
    const engine = ctx.getEngine();
    const generation = engine.getDocumentGeneration();
    const current = () =>
      ctx.getEngine() === engine && engine.getDocumentGeneration() === generation;
    let prevLayers = ctx.getPdfLayers?.() ?? [];
    ctx.patch({ pdfLayers: nextLayers });
    ctx.requestUpdate();
    const hiddenObjNums = nextLayers.filter((l) => !l.visible).map((l) => l.objNum);
    try {
      await engine.setLayerVisibility(hiddenObjNums);
      if (!current()) return;
      ctx.renderer.clearPageCache();
      ctx.triggerRerender();
    } catch (err) {
      if (!current()) return;
      rejectedLayers.set(nextLayers, prevLayers);
      if (ctx.getPdfLayers && ctx.getPdfLayers() !== nextLayers) return;
      while (rejectedLayers.has(prevLayers)) prevLayers = rejectedLayers.get(prevLayers) ?? [];
      ctx.patch({ pdfLayers: prevLayers });
      ctx.requestUpdate();
      ctx.emitError(err);
    }
  };

  return {
    onFormFieldChange: (p, a, v) => {
      // A focused control may emit change/blur before Lit removes the form layer's controls.
      if (ctx.host.disableForms || editBlocked()) return;
      ctx.renderer.updateFormField(p, a, v, ctx.getEngine(), ctx.emitError, () =>
        ctx.requestUpdate(),
      );
    },
    toggleSidebar: () => ctx.patch({ sidebarOpen: !ctx.getUi().sidebarOpen }),
    selectSidebarTab: (t) => ctx.patch({ sidebarTab: t }),
    onThumbFocus: (pageNumber) => {
      const root = ctx.renderRoot();
      if (focusThumbnail(root, pageNumber)) return;
      // Recenter the virtual window before focusing a page outside the current DOM.
      ctx.renderer.thumbCenterPage = pageNumber;
      ctx.requestUpdate();
      queueMicrotask(() => {
        if (!focusThumbnail(root, pageNumber)) return;
        const st = ctx.getViewerState();
        void ctx.renderer.renderThumbnails(root, st.document, ctx.getEngine(), st.rotation);
      });
    },
    onThumbScroll: (scrollTop, clientHeight) => {
      const st = ctx.getViewerState();
      const total = st?.document?.pages.length ?? 0;
      if (!ctx.renderer.setThumbScroll(scrollTop, clientHeight, total)) return;
      ctx.requestUpdate();
      setTimeout(() => {
        void ctx.renderer.renderThumbnails(
          ctx.renderRoot(),
          st?.document ?? null,
          ctx.getEngine(),
          st?.rotation ?? 0,
        );
      }, 0);
    },
    toggleSearch: () => {
      const root = ctx.renderRoot();
      if (ctx.getUi().searchOpen) {
        restoreSearchFocus(root);
        ctx.patch({ searchOpen: false });
        ctx.search.clear();
        return;
      }
      void openViewerSearch(
        root,
        () => {
          ctx.patch({ searchOpen: true });
          return ctx.host.updateComplete;
        },
        true,
      );
    },
    toggleTheme: () => ctx.patch({ theme: ctx.getUi().theme === "light" ? "dark" : "light" }),
    pickFile: (s) => pickViewerFile(ctx.renderRoot(), s, ctx.getEngine()),
    loadDocument: (s) => ctx.loadDocument(s),
    mergeDocument: (s) => runToolbarMutation(() => ctx.mergeDocument(s)),
    savePdf: (include = !!ctx.annotations.annotations?.length, generic) =>
      save(generic, include ? { includeAnnotations: true } : undefined),
    flattenPdf: (generic) => save(generic, { includeAnnotations: true, flatten: true }),
    goToPage: (p) => ctx.goToPage(p),
    runPageMutation: (op) => runToolbarMutation(() => ctx.runPageMutation(op)),
    triggerRerender: () => ctx.triggerRerender(),
    onZoomChange: (d) => applyZoom(ctx.getViewerState().zoom + d),
    onLayerToggle: (id, visible) => {
      const next = (ctx.getPdfLayers?.() ?? []).map((l) => (l.id === id ? { ...l, visible } : l));
      void applyLayers(next);
    },
    onLayerShowAll: () => {
      void applyLayers((ctx.getPdfLayers?.() ?? []).map((l) => ({ ...l, visible: true })));
    },
    onLayerHideAll: () => {
      void applyLayers((ctx.getPdfLayers?.() ?? []).map((l) => ({ ...l, visible: false })));
    },
    onEncryptSave: (opts, include = !!ctx.annotations.annotations?.length, generic) => {
      if (!opts.userPassword && !opts.ownerPassword) {
        ctx.patch({ encryptNotice: "encryptPasswordRequired" });
        ctx.emitError(new VellumError("INVALID_PASSWORD", ui().encryptPasswordRequired));
        return;
      }
      ctx.patch({ encryptNotice: null });
      void runPdfSave(
        ctx,
        async () => {
          const bytes = await ctx.saveDocument({
            encryption: opts,
            ...(include ? { includeAnnotations: true } : {}),
          });
          ctx.patch({ encryptNotice: "encryptSaveSuccess" });
          return bytes;
        },
        "encrypted",
        (err) => {
          ctx.patch({ encryptNotice: "encryptSaveFailed" });
          ctx.emitError(err);
        },
        generic,
      );
    },
    handleFitWidth: () => fit("width"),
    handleFitPage: () => fit("page"),
    setViewMode: (m) => {
      ctx.patch({ viewMode: m });
      ctx.triggerRerender();
    },
    extractPage: (i, generic) =>
      void runPdfSave(ctx, () => ctx.extractPages([i]), { pageIndex: i }, ctx.emitError, generic),
    redactMatches: () => {
      if (ctx.annotations.permissions?.readOnly || editBlocked()) return;
      if (ctx.search.errorCode || !ctx.search.hasSearched || !ctx.search.matches.length) return;
      const engine = ctx.getEngine();
      if (!engine.supportsRedaction()) return;
      const regions = ctx.search.matches.flatMap((m) =>
        m.rects.map((r) => ({
          pageIndex: m.pageIndex,
          rect: { x: r.left, y: r.top, width: r.width, height: r.height },
        })),
      );
      if (regions.length === 0) return;
      ctx.patch({ redacting: true });
      void engine
        .applyRedactions(regions)
        .then((result) => {
          if (result && result.appliedRegions === 0 && result.removedObjects === 0) {
            ctx.emitError(new VellumError("ANNOTATION_FAILED", ui().noMatchesRedacted));
            return;
          }
          ctx.search.clear();
          ctx.refreshAfterChange();
        })
        .catch(ctx.emitError)
        .finally(() => ctx.patch({ redacting: false }));
    },
    runSearch: (startAt) =>
      ctx.search.execute(ctx.getEngine(), ctx.requestUpdate, focusMatch, startAt, (code, error) => {
        if (error && ctx.renderer.interruption.report(ctx.getEngine(), error, false)) return;
        // A parser exception can contain the entire search query.
        ctx.emitError(new VellumError(code, formatErrorMessage(code, ctx.host.locale)));
      }),
    focusSearchMatch: focusMatch,
    closeSearch: () => {
      restoreSearchFocus(ctx.renderRoot());
      ctx.patch({ searchOpen: false });
      ctx.search.clear();
    },
    openSignatureModal: () => ctx.patch({ signatureModalOpen: true }),
    applySignature: (dataUrl) => {
      ctx.patch({ signatureModalOpen: false });
      if (ctx.annotations.permissions?.readOnly) return;
      ctx.annotations.setSignatureDataUrl(dataUrl);
      ctx.requestUpdate();
    },
    closeSignatureModal: ctx.closeSignatureModal,
    toggleSignaturePanel: ctx.toggleSignaturePanel,
    closeSignaturePanel: ctx.closeSignaturePanel,
    onToggleWarnings: ctx.onToggleWarnings,
    onDismissWarnings: ctx.onDismissWarnings,
    submitPassword: ctx.submitPassword,
    cancelPassword: ctx.cancelPassword,
    emitMutation: ctx.emitMutation,
    applyRedactions: ctx.applyRedactions,
    exportXfdf: () => {
      if (ctx.getViewerState()?.document?.mimeType !== "application/pdf") return;
      const done = (xfdf: string) => xfdf.trim() && dispatchXfdfExport(ctx.host, xfdf);
      void ctx.exportXfdf().then(done).catch(ctx.emitError);
    },
    importXfdf: ctx.importXfdf,
    emitError: ctx.emitError,
    handleAnnotPointerStart: ctx.handleAnnotStart,
    handleAnnotPointerEnd: ctx.handleAnnotEnd,
    onJumpToAnnotation: (annot) => {
      ctx.annotations.selectAnnotation(annot.id);
      ctx.goToPage(annot.pageIndex + 1);
      ctx.requestUpdate();
    },
    onAddWatermark: () => {
      const pageIdx = Math.max(0, (ctx.getViewerState()?.currentPage ?? 1) - 1);
      const text = ctx.annotations.noteText.trim() || "CONFIDENTIAL";
      ctx.emitMutation(ctx.annotations.addWatermark(ctx.getEngine(), pageIdx, text));
    },
    ...createReviewMutationHandlers(ctx.emitMutation, ctx.annotations, ctx.getEngine),
    requestUpdate: ctx.requestUpdate,
  };
}
