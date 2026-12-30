import type {
  DocumentSource,
  LoadDocumentOptions,
  PdfAttachmentRow,
  PdfLayer,
  PdfSignatureReport,
  RedactionResult,
  SaveDocumentOptions,
  SearchMatch,
  VellumEngine,
  ViewerState,
} from "@vellum-sdk/core";
import { customElement, state } from "lit/decorators.js";
import { withHostFormLayer } from "./components/form-layer-options.js";
import { viewerLinkOptions } from "./components/link-layer.js";
import type { SidebarTab } from "./components/viewer-sidebar.js";
import type { ViewMode } from "./components/viewer-toolbar.js";
import { viewerAnnotationPermissions } from "./controllers/annotation-access.js";
import { AnnotationController } from "./controllers/annotation-controller.js";
import { createViewerAliasBinding } from "./controllers/author-alias.js";
import { dispatchDocumentHotkey, setActiveViewerHost } from "./controllers/keyboard-controller.js";
import {
  dispatchOperationError,
  dispatchViewerError,
  type LoadFailure,
} from "./controllers/load-failure.js";
import { SearchController } from "./controllers/search-controller.js";
import { TouchGestureController } from "./controllers/touch-gesture-controller.js";
import {
  type CustomHeaderItem,
  type CustomPanelDefinition,
  UiCustomizationRegistry,
} from "./controllers/ui-customization.js";
import type { EncryptNotice } from "./controllers/viewer-actions.js";
import { type ViewerCommand, ViewerCommands } from "./controllers/viewer-commands.js";
import { ViewerConfirmations } from "./controllers/viewer-confirmations.js";
import {
  bindViewerElementMount,
  handleViewerConnected,
  handleViewerDisconnected,
  subscribeViewerState,
  syncViewerLocale,
} from "./controllers/viewer-connect.js";
import { renderViewerElement } from "./controllers/viewer-element-render.js";
import { buildKeyDownContext, wireViewerElement } from "./controllers/viewer-host-actions.js";
import {
  applyViewerRedactions,
  applyZoomWithAnchor,
  createViewerEngine,
  goToViewerPage,
  handleViewerHostKeyDown,
  resetViewerCaches,
  runViewerPageMutation,
  syncViewerObserver,
  triggerViewerRerender,
} from "./controllers/viewer-lifecycle.js";
import { runHostLoadDocument } from "./controllers/viewer-load-helper.js";
import { updateViewerAccess, viewerAccess } from "./controllers/viewer-permissions.js";
import {
  bindViewerSaasContextMenu,
  runViewerUpdatedHooks,
  shouldKeepToolAfterAction,
} from "./controllers/viewer-saas-options.js";
import {
  attachViewerSignaturePolicy,
  syncViewerSignaturePolicy,
} from "./controllers/viewer-signature-policy.js";
import { mergeViewerDocument } from "./controllers/viewer-tools-zoom.js";
import { ViewportRenderController } from "./controllers/viewport-render-controller.js";
import { ViewportScrollSync } from "./controllers/viewport-scroll.js";
import { ViewerApi } from "./generated/viewer-api.js";
import { vellumViewerStyles } from "./styles/signature-status-styles.js";
export type ViewerTheme = "light" | "dark" | "high-contrast";
@customElement("vellum-viewer")
export class VellumViewerElement extends ViewerApi {
  static styles = vellumViewerStyles;
  /** @internal */ @state() viewerState!: ViewerState;
  /** @internal */ @state() sidebarOpen = true;
  /** @internal */ @state() sidebarTab: SidebarTab = "thumbnails";
  /** @internal */ @state() searchOpen = false;
  /** @internal */ @state() signatureModalOpen = false;
  /** @internal */ @state() signatureReport: PdfSignatureReport | null = null;
  /** @internal */ @state() signaturePanelOpen = false;
  /** @internal */ @state() pdfLayers: PdfLayer[] = [];
  /** @internal */ @state() pdfLayerLimitExceeded = false;
  /** @internal */ @state() pdfAttachments: PdfAttachmentRow[] = [];
  /** @internal */ @state() encryptNotice: EncryptNotice = null;
  /** @internal */ @state() passwordModalOpen = false;
  /** @internal */ @state() passwordError = "";
  /** @internal */ @state() loadFailure: LoadFailure | null = null;
  /** @internal */ readonly replyDrafts = new Map<string, string>();
  /** @internal */ @state() warningsExpanded = false;
  /** @internal */ @state() warningsDismissed = false;
  /** @internal */ @state() redacting = false;
  /** @internal Set by a workspace that masks titles. */ @state() hideTitle = false;
  /** @internal */ @state() viewMode: ViewMode = "continuous";
  private engine!: VellumEngine;
  private pendingPasswordSource: { source: DocumentSource; options?: LoadDocumentOptions } | null =
    null;
  private unsubscribe: (() => void) | null = null;
  private loadEpoch = 0;
  /** @internal */ readonly isRestoringSnapshot = () =>
    !!this.mountRt.reconnect && this.mountRt.restoringEpoch === this.loadEpoch;
  /** @internal */ readonly getLoadEpoch = () => this.loadEpoch;
  private readonly confirmations = new ViewerConfirmations(this);
  private readonly commands = new ViewerCommands(this);
  protected implRunCommand = (command: ViewerCommand) => this.commands.run(command);
  protected implGetControlState = () => this.commands.state();
  private emitError = (err: unknown) => dispatchOperationError(this, err);
  /** @internal */ readonly renderer = new ViewportRenderController(this);
  private readonly linkOptions = viewerLinkOptions(this);
  private readonly scrollSync = new ViewportScrollSync();
  private readonly touchGestures = new TouchGestureController();
  /** @internal */ readonly search = new SearchController();
  /** @internal */ readonly annotations = new AnnotationController(
    viewerAnnotationPermissions(this),
    () => viewerAccess(this).permissions.canModify,
  );
  private readonly authorAliases = createViewerAliasBinding(this, this.annotations);
  private readonly uiCustomization = new UiCustomizationRegistry();
  /** @internal */ readonly onWindowKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
  /** @internal */ readonly onActivateHost = () => setActiveViewerHost(this);
  private readonly patch = (next: Record<string, unknown>) => Object.assign(this, next);
  private readonly mountRt = bindViewerElementMount(
    this as unknown as Parameters<typeof bindViewerElementMount>[0],
  );
  private readonly shellActions = wireViewerElement(this, {
    renderer: this.renderer,
    search: this.search,
    annotations: this.annotations,
    engine: () => this.engine,
    viewerState: () => this.viewerState,
    ui: () => ({ sidebarOpen: this.sidebarOpen, searchOpen: this.searchOpen }),
    signaturePanelOpen: () => this.signaturePanelOpen,
    pdfLayers: () => this.pdfLayers,
    pendingPasswordSource: () => this.pendingPasswordSource,
    patch: this.patch,
    goToMatch: (match) => this.implGoToPage(match.pageIndex + 1, match),
    runPageMutation: (op) => this.runPageMutation(op),
    refreshAfterChange: () => this.refreshAfterDocumentChange(),
    triggerRerender: (align) => this.triggerRerender(align),
    emitError: this.emitError,
    emitMutation: (p) => this.emitMutation(p),
  });
  connectedCallback(): void {
    super.connectedCallback();
    handleViewerConnected(this, this.mountRt);
    bindViewerSaasContextMenu(this);
  }
  disconnectedCallback(): void {
    super.disconnectedCallback();
    handleViewerDisconnected(this, this.mountRt);
  }
  protected willUpdate(changed: Map<string, unknown>): void {
    this.annotations.keepSelectedTool = shouldKeepToolAfterAction(this);
    updateViewerAccess(this, this.annotations);
    this.authorAliases.sync(changed);
  }
  protected updated(changed: Map<string, unknown>): void {
    const { mountRt, renderer, scrollSync, engine, loadEpoch } = this;
    const setLimit = (n: number) => renderer.setLimit(n, this.memoryBudgetBytes);
    runViewerUpdatedHooks(this, changed, {
      mountRt,
      setLimit,
      setScrollSync: (e) => scrollSync.setEnabled(e),
      setupObserver: (f) => this.setupObserver(f),
    });
    syncViewerLocale(this, changed, renderer, () => this.triggerRerender());
    // Lit replaces the canvas nodes when the Pages tab or sidebar is remounted.
    if (
      this.viewerState?.document &&
      (changed.has("sidebarOpen") || changed.has("sidebarTab") || changed.has("disabledElements"))
    ) {
      const { document, rotation } = this.viewerState;
      const visible =
        this.sidebarOpen &&
        this.sidebarTab === "thumbnails" &&
        !this.disabledElements?.includes("sidebar");
      void renderer.renderThumbnails(this.renderRoot, visible ? document : null, engine, rotation);
    }
    const isCurrent = () => loadEpoch === this.loadEpoch;
    syncViewerSignaturePolicy(this, changed, engine, isCurrent, (r) =>
      this.patch({ signatureReport: r }),
    );
  }
  /** @internal */ initEngine(): void {
    this.unsubscribe?.();
    this.engine?.dispose();
    this.engine = createViewerEngine(this);
    attachViewerSignaturePolicy(this, this.engine);
    this.unsubscribe = subscribeViewerState(this, this.renderer, () => this.triggerRerender());
  }
  protected async implVerifySignatures(
    options?: Parameters<VellumEngine["verifySignatures"]>[0],
  ): Promise<PdfSignatureReport> {
    const epoch = this.loadEpoch;
    const report = await this.engine.verifySignatures(options);
    if (epoch === this.loadEpoch) this.signatureReport = report;
    return report;
  }
  protected implClearDocument(): void {
    this.loadEpoch += 1;
    this.loadFailure = null;
    this.mountRt.lastLoaded = null;
    this.mountRt.reconnect = undefined;
    this.mountRt.hasNonStringRequest = false;
    this.resetCaches();
    this.patch({ passwordModalOpen: false, passwordError: "", pendingPasswordSource: null });
    this.engine.clear();
  }
  protected implGetLastLoadedSource = () => this.mountRt.lastLoaded?.source ?? null;
  protected implGetLastLoadedOptions = () => this.mountRt.lastLoaded?.options;
  private updateUi<T>(fn: () => T): T {
    const out = fn();
    this.requestUpdate();
    return out;
  }
  protected implRegisterHeaderItem = (item: CustomHeaderItem) =>
    this.updateUi(() => this.uiCustomization.registerHeaderItem(item));
  protected implUnregisterHeaderItem = (id: string) =>
    this.updateUi(() => this.uiCustomization.unregisterHeaderItem(id));
  protected implRegisterCustomPanel = (panel: CustomPanelDefinition) =>
    this.updateUi(() => this.uiCustomization.registerCustomPanel(panel));
  protected implUnregisterCustomPanel = (id: string) =>
    this.updateUi(() => this.uiCustomization.unregisterCustomPanel(id));
  protected implToggleCustomPanel = (id: string) =>
    this.updateUi(() => this.uiCustomization.toggleCustomPanel(id));
  protected implGetEngine = (): VellumEngine => this.engine;
  protected implSyncAnnotations = async (): Promise<void> => {
    await this.annotations.syncFromEngine(this.engine);
    this.requestUpdate();
  };
  protected implExportXfdf = async (): Promise<string> => this.annotations.exportXfdf(this.engine);
  protected implImportXfdf = async (xml: string): Promise<number> => {
    const n = await this.annotations.importXfdf(this.engine, xml);
    this.requestUpdate();
    return n;
  };
  protected implSaveDocument = (options?: SaveDocumentOptions) => this.engine.saveDocument(options);
  protected implExtractPages = (pageIndices: number[]) => this.engine.extractPages(pageIndices);
  /** On failure, emits viewer-error once and rejects with the original error. */
  protected implMergeDocument = (source: DocumentSource) =>
    this.runPageMutation(() =>
      mergeViewerDocument(source, () => this.engine, this.renderer, this.patch),
    );
  protected implApplyRedactions = (): Promise<RedactionResult> =>
    applyViewerRedactions(
      this.annotations,
      this.engine,
      (v) => {
        this.redacting = v;
      },
      () => this.refreshAfterDocumentChange(),
      this.emitError,
    );
  /** Keeps the open document on failure. Subscribe to `viewer-error` for details (#1345). */
  protected async implLoadDocument(
    source: DocumentSource,
    options?: LoadDocumentOptions,
  ): Promise<void> {
    const epoch = ++this.loadEpoch;
    this.mountRt.hasNonStringRequest = typeof source !== "string";
    await runHostLoadDocument(this, epoch, source, options, {
      engine: this.engine,
      renderer: this.renderer,
      annotations: this.annotations,
      getLoadEpoch: () => this.loadEpoch,
      patch: this.patch,
      resetCaches: () => this.resetCaches(),
      setupObserver: (f) => this.setupObserver(f),
      emitDoc: (doc) => {
        this.mountRt.lastLoaded = { source, options, boundSrc: this.src };
        this.emit("document-load", doc);
      },
      emitError: (err) => dispatchViewerError(this, this.locale, err),
    });
  }
  protected implGoToPage(pageNumber: number, match?: SearchMatch): void {
    goToViewerPage(
      pageNumber,
      this.engine,
      this.renderRoot,
      this.renderer,
      this.scrollSync,
      () => this.viewerState.currentPage,
      () => this.requestUpdate(),
      (page) => this.emit("page-change", { page }),
      () => this.updateComplete,
      () => this.setupObserver(false),
      match,
    );
  }
  private emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
  private resetCaches(): void {
    this.replyDrafts.clear();
    this.authorAliases.reset();
    resetViewerCaches(this.renderer, this.search, this.annotations, this.patch);
  }
  private setupObserver(forceRerender: boolean): void {
    syncViewerObserver(
      this.renderRoot,
      this.viewerState,
      this.engine,
      this.renderer,
      this.scrollSync,
      this.viewMode,
      forceRerender,
      () => this.requestUpdate(),
      (p) => this.emit("page-change", { page: p }),
    );
    const vp = this.renderRoot.querySelector<HTMLElement>(".viewport");
    const zoom = () => this.viewerState?.zoom ?? 1;
    this.touchGestures.attach(vp, zoom, this.setZoomAnchored.bind(this), () => {
      if (!this.annotations.draft?.touchInk) return;
      this.annotations.draft = null;
      this.requestUpdate();
    });
  }
  protected implSetZoomAnchored(nextZoom: number, anchor?: { x: number; y: number }): void {
    const { engine, renderRoot, renderer, viewMode, updateComplete } = this;
    applyZoomWithAnchor({
      nextZoom,
      anchor,
      engine,
      renderRoot,
      renderer,
      viewMode,
      updateComplete,
      setupObserver: (f) => this.setupObserver(f),
      emitPageChange: (page) => this.emit("page-change", { page }),
    });
  }
  /** @internal */ refreshAfterDocumentChange(): void {
    this.renderer.clearTexts();
    this.search.clear();
    this.triggerRerender();
    void this.annotations.syncFromEngine(this.engine).finally(() => this.requestUpdate());
  }
  private async runPageMutation(op: () => Promise<unknown>): Promise<void> {
    await runViewerPageMutation(op, () => this.refreshAfterDocumentChange(), this.emitError);
  }
  private triggerRerender(align?: "fit"): void {
    triggerViewerRerender(
      this.renderer,
      this.renderRoot,
      this.engine,
      this.viewerState,
      this.updateComplete,
      (f) => this.setupObserver(f),
      this.viewMode,
      align,
    );
  }
  private handleKeyDown(event: KeyboardEvent): void {
    if (this.inert || dispatchDocumentHotkey(this, event, this.shellActions)) return;
    handleViewerHostKeyDown(
      buildKeyDownContext(
        this,
        event,
        this.engine,
        this.renderRoot,
        Boolean(this.viewerState?.document),
        this.annotations,
        this.signatureModalOpen,
        this.searchOpen,
        this.search,
        this.patch,
        (p) => this.emitMutation(p),
        () => this.requestUpdate(),
      ),
    );
  }
  private emitMutation(promise: Promise<unknown>): void {
    void promise.catch(this.emitError).finally(() => this.requestUpdate());
  }
  render() {
    return withHostFormLayer(this, () =>
      renderViewerElement(this, {
        renderer: this.renderer,
        search: this.search,
        annotations: this.annotations,
        engine: this.engine,
        uiCustomization: this.uiCustomization,
        shellActions: this.shellActions,
        confirmations: this.confirmations,
        authorAliases: this.authorAliases,
        linkOptions: this.linkOptions,
        requestUpdate: () => this.requestUpdate(),
      }),
    );
  }
}
declare global {
  interface HTMLElementTagNameMap {
    "vellum-viewer": VellumViewerElement;
  }
}
