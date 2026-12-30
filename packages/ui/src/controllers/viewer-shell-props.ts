import type {
  Annotation,
  AnnotationStatus,
  DocumentSource,
  FormField,
  PageLink,
  PageTextContent,
  PdfEncryptionOptions,
  PdfSignatureReport,
  SearchMatch,
  VellumEngine,
  VellumUiMessages,
  ViewerState,
} from "@vellum-sdk/core";
import type { FormFieldChangeHandler } from "../components/form-layer.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { SidebarTab } from "../components/viewer-sidebar.js";
import type { ViewerToolsState, ViewMode } from "../components/viewer-toolbar.js";
import type { ViewerTheme } from "../vellum-viewer.js";
import { canDeleteSelected, canEditAllAnnotations } from "./annotation-access.js";
import type { AnnotationController } from "./annotation-controller.js";
import { annotationEdits } from "./annotation-edits.js";
import type { DraftHandlers } from "./annotation-pointer.js";
import type { StampPreset } from "./annotation-presets.js";
import { readSelectedTextFile, takeEditFile, takeSelectedFile } from "./document-io.js";
import type { ViewerShortcutActions } from "./keyboard-controller.js";
import { printDocumentHighDpi } from "./print-controller.js";
import type { SearchController } from "./search-controller.js";
import type { CustomHeaderItem, CustomPanelDefinition } from "./ui-customization.js";
import { setAnnotationInput } from "./viewer-annot-lifecycle.js";
import type { AddWatermark } from "./watermarks.js";

export interface ViewerShellHost extends ViewerToolsState {
  viewerState: ViewerState;
  messages: VellumUiMessages;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  searchOpen: boolean;
  signatureModalOpen: boolean;
  signatureReport: PdfSignatureReport | null;
  signaturePanelOpen: boolean;
  onLayerToggle: (id: string, visible: boolean) => void;
  onLayerShowAll: () => void;
  onLayerHideAll: () => void;
  onEncryptSave: (options: PdfEncryptionOptions, include?: boolean, generic?: boolean) => void;
  passwordModalOpen: boolean;
  passwordError: string;
  loadErrorNotice?: string | null;
  loadErrorTitle?: string;
  replyDrafts?: ReadonlyMap<string, string>;
  onDismissLoadError?: () => void;
  onReplyDraftChange?: (parentId: string, value: string) => void;
  locale?: "en" | "ko";
  warningsExpanded?: boolean;
  warningsDismissed?: boolean;
  onToggleWarnings?: () => void;
  onDismissWarnings?: () => void;
  redacting: boolean;
  hideTitle?: boolean;
  viewMode: ViewMode;
  theme: "light" | "dark" | "high-contrast";
  fileAccept?: string;
  disabledElements?: string[];
  customHeaderItems?: CustomHeaderItem[];
  activeCustomPanel?: CustomPanelDefinition | null;
  onCloseCustomPanel?: () => void;
  pageTexts: Map<number, PageTextContent>;
  pageFormFields: Map<number, FormField[]>;
  pageLinks: Map<number, PageLink[]>;
  onFormFieldChange: FormFieldChangeHandler;
  thumbWindowCenterPage?: number | null;
  search: SearchController;
  annotations: AnnotationController;
  engine: VellumEngine;
  toggleSidebar: () => void;
  selectSidebarTab: (tab: SidebarTab) => void;
  onThumbScroll?: (scrollTop: number, clientHeight: number) => void;
  onThumbFocus?: (pageNumber: number) => void;
  toggleSearch: () => void;
  setTheme: (theme: ViewerTheme) => void;
  pickFile: (selector: string) => void;
  loadDocument: (source: DocumentSource) => Promise<void>;
  mergeDocument: (source: DocumentSource) => Promise<void>;
  savePdf: (include?: boolean, generic?: boolean) => void;
  flattenPdf: (generic?: boolean) => void;
  goToPage: (pageNumber: number) => void;
  runPageMutation: (op: () => Promise<unknown>) => Promise<void>;
  triggerRerender: () => void;
  handleFitWidth: () => void;
  handleFitPage: () => void;
  setViewMode: (mode: ViewMode) => void;
  extractPage: (pageIndex: number, generic?: boolean) => void;
  onZoomChange?: (delta: number) => void;
  redactMatches: () => void;
  runSearch: (startAt?: "first" | "last") => Promise<void>;
  focusSearchMatch: (match: SearchMatch | null) => void;
  closeSearch: () => void;
  openSignatureModal: () => void;
  applySignature: (dataUrl: string) => void;
  closeSignatureModal: () => void;
  toggleSignaturePanel: () => void;
  closeSignaturePanel: () => void;
  submitPassword: (password: string) => void;
  cancelPassword: () => void;
  emitMutation: (promise: Promise<unknown>) => void;
  applyRedactions: () => Promise<unknown>;
  exportXfdf: () => void;
  importXfdf: (xml: string) => Promise<number>;
  emitError: (err: unknown) => void;
  handleAnnotPointerStart: DraftHandlers["onPointerStart"];
  handleAnnotPointerEnd: DraftHandlers["onPointerEnd"];
  onJumpToAnnotation: (annot: Annotation) => void;
  onAddWatermark: AddWatermark;
  onSetAnnotationStatus: (id: string, status: AnnotationStatus) => unknown;
  onSubmitReply: (parentId: string, contents: string) => unknown;
  requestUpdate: () => void;
}

export function buildViewerShellProps(host: ViewerShellHost): ViewerShellProps {
  return {
    trustedTypesPolicy: host.engine?.trustedTypesPolicy,
    onModuleError: host.emitError,
    viewerState: host.viewerState,
    messages: host.messages,
    sidebarOpen: host.sidebarOpen,
    sidebarTab: host.sidebarTab,
    thumbWindowCenterPage: host.thumbWindowCenterPage,
    onThumbScroll: host.onThumbScroll,
    onThumbFocus: host.onThumbFocus,
    searchOpen: host.searchOpen,
    signatureModalOpen: host.signatureModalOpen,
    signatureReport: host.signatureReport,
    signaturePanelOpen: host.signaturePanelOpen,
    pdfLayers: host.pdfLayers,
    pdfLayerLimitExceeded: host.pdfLayerLimitExceeded,
    pdfAttachments: host.pdfAttachments,
    encryptStatus: host.encryptStatus,
    encryptError: host.encryptError,
    onLayerToggle: host.onLayerToggle,
    onLayerShowAll: host.onLayerShowAll,
    onLayerHideAll: host.onLayerHideAll,
    onEncryptSave: (opts, _, include, generic) => host.onEncryptSave(opts, include, generic),
    passwordModalOpen: host.passwordModalOpen,
    passwordError: host.passwordError,
    loadErrorNotice: host.loadErrorNotice,
    loadErrorTitle: host.loadErrorTitle,
    replyDrafts: host.replyDrafts,
    onDismissLoadError: host.onDismissLoadError,
    onReplyDraftChange: host.onReplyDraftChange,
    locale: host.locale,
    warningsExpanded: host.warningsExpanded,
    warningsDismissed: host.warningsDismissed,
    onToggleWarnings: host.onToggleWarnings,
    onDismissWarnings: host.onDismissWarnings,
    redacting: host.redacting,
    hideTitle: host.hideTitle,
    viewMode: host.viewMode,
    theme: host.theme,
    fileAccept: host.fileAccept,
    disabledElements: host.disabledElements,
    customHeaderItems: host.customHeaderItems,
    activeCustomPanel: host.activeCustomPanel,
    onCloseCustomPanel: host.onCloseCustomPanel,
    pageTexts: host.pageTexts,
    pageFormFields: host.pageFormFields,
    pageLinks: host.pageLinks,
    onFormFieldChange: host.onFormFieldChange,
    search: host.search,
    annotations: host.annotations,
    edits: host.disabledElements?.includes("annotations") ? undefined : annotationEdits(host),
    onToggleSidebar: host.toggleSidebar,
    onSelectSidebarTab: host.selectSidebarTab,
    onToggleSearch: host.toggleSearch,
    onOpenFileClick: () => host.pickFile("#file-picker"),
    onFileInputChange: (e) => {
      const file = takeSelectedFile(e);
      if (file) void host.loadDocument(file);
    },
    onMergePdfClick: () => host.pickFile("#merge-picker"),
    onMergePdfFile: (e) => {
      const file = takeEditFile(e, host);
      if (file) void host.mergeDocument(file);
    },
    onSavePdf: (_, include, generic) => host.savePdf(include, generic),
    onFlattenPdf: (_, generic) => host.flattenPdf(generic),
    onDropFile: (file) => void host.loadDocument(file),
    onGoToPage: host.goToPage,
    onRotatePage: (p) => void host.runPageMutation(() => host.engine.rotatePage(p, 90)),
    onMovePage: (from, to) => void host.runPageMutation(() => host.engine.movePage(from, to)),
    onDeletePage: (p) => void host.runPageMutation(() => host.engine.deletePage(p)),
    onExtractPage: (page, _, generic) => host.extractPage(page, generic),
    onZoomChange: (d) => host.onZoomChange?.(d),
    onFitWidth: host.handleFitWidth,
    onFitPage: host.handleFitPage,
    onViewModeChange: host.setViewMode,
    onRotate: () => {
      host.engine.rotateClockwise();
      host.triggerRerender();
    },
    onPrint: (_, genericPrintTitle) =>
      void printDocumentHighDpi(host.engine, {
        rotation: host.viewerState.rotation,
        genericPrintTitle,
        locale: host.locale,
      }).catch((err) => host.emitError(err)),
    onThemeChange: host.setTheme,
    onSearchQueryChange: (q) => {
      host.search.setQuery(q);
      host.requestUpdate();
    },
    onToggleWholeWord: () => {
      host.search.toggleWholeWord();
      host.requestUpdate();
    },
    onToggleRegex: () => {
      host.search.toggleRegex();
      host.requestUpdate();
    },
    onSearchSubmit: () => void host.runSearch(),
    onSearchNext: () => {
      host.focusSearchMatch(host.search.nextMatch());
      host.requestUpdate();
    },
    onSearchPrev: () => {
      if (!host.search.total) return void host.runSearch("last");
      host.focusSearchMatch(host.search.prevMatch());
      host.requestUpdate();
    },
    onRedactMatches: host.redactMatches,
    onSearchClose: host.closeSearch,
    onSelectTool: (tool) => {
      if (tool !== "select" && host.annotations.permissions?.readOnly) return;
      if (tool === "signature") return host.openSignatureModal();
      host.annotations.setTool(tool);
      host.requestUpdate();
    },
    onStampPresetChange: (preset: StampPreset) => {
      host.annotations.stampPreset = preset;
      host.requestUpdate();
    },
    onAddWatermark: host.onAddWatermark,
    onCommentsOpenChange: (open) => {
      host.annotations.commentsOpen = open;
      host.requestUpdate();
    },
    onSignatureApply: host.applySignature,
    onSignatureClose: host.closeSignatureModal,
    onToggleSignaturePanel: host.toggleSignaturePanel,
    onCloseSignaturePanel: host.closeSignaturePanel,
    onPasswordSubmit: host.submitPassword,
    onPasswordCancel: host.cancelPassword,
    onNoteTextChange: (text) => {
      setAnnotationInput(host.annotations, text);
    },
    onUndo: () => host.emitMutation(host.annotations.undo(host.engine)),
    onRedo: () => host.emitMutation(host.annotations.redo(host.engine)),
    onDeleteAnnotation: () => host.emitMutation(host.annotations.removeSelected(host.engine)),
    onApplyRedactions: () => void host.applyRedactions().catch(() => undefined),
    onExportXfdf: host.exportXfdf,
    onImportXfdfClick: () => {
      if (canEditAllAnnotations(host.annotations.permissions)) host.pickFile("#xfdf-picker");
    },
    onImportXfdfFile: (e) => {
      if (!canEditAllAnnotations(host.annotations.permissions)) return;
      readSelectedTextFile(e, host, (xml) => {
        if (canEditAllAnnotations(host.annotations.permissions)) return host.importXfdf(xml);
      });
    },
    onSelectAnnotation: (id) => {
      host.annotations.selectAnnotation(id);
      host.requestUpdate();
    },
    onAnnotPointerStart: host.handleAnnotPointerStart,
    onAnnotPointerMove: (pt, pressure) => {
      if (host.annotations.moveDraft(pt, host.viewerState.rotation, pressure)) host.requestUpdate();
    },
    onAnnotPointerEnd: host.handleAnnotPointerEnd,
    onReviewFilterTypeChange: (value) => {
      host.annotations.filterType = value;
      host.requestUpdate();
    },
    onReviewFilterStatusChange: (value) => {
      host.annotations.filterStatus = value;
      host.requestUpdate();
    },
    onReviewFilterAuthorChange: (value) => {
      host.annotations.filterAuthor = value;
      host.requestUpdate();
    },
    onJumpToAnnotation: host.onJumpToAnnotation,
    onSetAnnotationStatus: host.onSetAnnotationStatus,
    onSubmitReply: host.onSubmitReply,
  };
}

export function isInvalidPasswordError(
  err: unknown,
  fallbackCode: string | null | undefined,
): boolean {
  const code = (err as { code?: string } | null)?.code ?? fallbackCode;
  return code === "INVALID_PASSWORD";
}

export function createViewerKeyArgs(
  hasDocument: boolean,
  annotations: AnnotationController,
  signatureModalOpen: boolean,
  searchOpen: boolean,
  actions: ViewerShortcutActions,
) {
  const canEditAll = canEditAllAnnotations(annotations.permissions);
  return {
    hasDocument,
    canUndo: canEditAll && annotations.history.canUndo,
    canRedo: canEditAll && annotations.history.canRedo,
    canDeleteSelected: canDeleteSelected(annotations),
    hasSelectedAnnotation: Boolean(annotations.selectedId),
    signatureModalOpen,
    searchOpen,
    readOnly: Boolean(annotations.permissions?.readOnly),
    hasActiveToolOrSelection: annotations.tool !== "select" || Boolean(annotations.selectedId),
    ...actions,
  };
}

export function buildViewerPropsFromState(
  state: ViewerToolsState & {
    viewerState: ViewerState;
    messages: VellumUiMessages;
    sidebarOpen: boolean;
    sidebarTab: SidebarTab;
    thumbWindowCenterPage?: number | null;
    searchOpen: boolean;
    signatureModalOpen: boolean;
    signatureReport: PdfSignatureReport | null;
    signaturePanelOpen: boolean;
    passwordModalOpen: boolean;
    passwordError: string;
    loadErrorNotice?: string | null;
    loadErrorTitle?: string;
    replyDrafts?: ReadonlyMap<string, string>;
    onDismissLoadError?: () => void;
    onReplyDraftChange?: (parentId: string, value: string) => void;
    locale?: "en" | "ko";
    warningsExpanded?: boolean;
    warningsDismissed?: boolean;
    redacting: boolean;
    hideTitle?: boolean;
    viewMode: ViewMode;
    theme: "light" | "dark" | "high-contrast";
    fileAccept?: string;
    disabledElements?: string[];
    customHeaderItems?: CustomHeaderItem[];
    activeCustomPanel?: CustomPanelDefinition | null;
    onCloseCustomPanel?: () => void;
    pageTexts: Map<number, PageTextContent>;
    pageFormFields: Map<number, FormField[]>;
    pageLinks: Map<number, PageLink[]>;
    search: SearchController;
    annotations: AnnotationController;
    engine: VellumEngine;
  },
  actions: Omit<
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
    | "warningsExpanded"
    | "warningsDismissed"
    | "redacting"
    | "hideTitle"
    | "viewMode"
    | "theme"
    | "fileAccept"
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
  >,
): ViewerShellProps {
  return buildViewerShellProps({ ...state, ...actions });
}
