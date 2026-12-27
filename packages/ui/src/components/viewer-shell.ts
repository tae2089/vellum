import type {
  Annotation,
  AnnotationPoint,
  AnnotationStatus,
  EffectiveUiPermissions,
  FormField,
  PageLink,
  PageTextContent,
  PdfSignatureReport,
  VellumUiMessages,
  ViewerState,
} from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AnnotationController, AnnotationTool } from "../controllers/annotation-controller.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import type { StampPreset } from "../controllers/annotation-presets.js";
import type { SearchController } from "../controllers/search-controller.js";
import { copyPageSelection } from "../controllers/selection-copy.js";
import type { CustomHeaderItem, CustomPanelDefinition } from "../controllers/ui-customization.js";
import { shellAccess } from "../controllers/viewer-permissions.js";
import { elementStyle } from "../styles/element-style.js";
import { annotationToolbarState, renderAnnotationToolbar } from "./annotation-toolbar.js";
import type { FormFieldChangeHandler } from "./form-layer.js";
import type { LinkLayerOptions } from "./link-layer.js";
import { renderSearchBar, searchBarState } from "./search-bar.js";
import { renderSignaturePopover } from "./signature-status.js";
import { type ViewerModuleOptions, viewerModule } from "./viewer-module.js";
import { computeLiveStatus, renderLoadErrorBanner, resolveEmptyHint } from "./viewer-notices.js";
import { renderViewerSidebar, type SidebarTab } from "./viewer-sidebar.js";
import {
  renderViewerToolbar,
  type ViewerToolbarProps,
  type ViewerToolsState,
  type ViewMode,
} from "./viewer-toolbar.js";
import { renderViewerViewport } from "./viewer-viewport.js";
import { renderDocumentWarningsBanner } from "./warning-banner.js";
export interface ViewerShellProps extends ViewerModuleOptions, ViewerToolsState {
  viewerState: ViewerState;
  messages: VellumUiMessages;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  thumbWindowCenterPage?: number | null;
  onThumbScroll?: (scrollTop: number, clientHeight: number) => void;
  onThumbFocus?: (pageNumber: number) => void;
  searchOpen: boolean;
  signatureModalOpen: boolean;
  signatureReport: PdfSignatureReport | null;
  signaturePanelOpen: boolean;
  onLayerToggle?: (id: string, visible: boolean) => void;
  onLayerShowAll?: () => void;
  onLayerHideAll?: () => void;
  onEncryptSave?: ViewerToolbarProps["onEncryptSave"];
  passwordModalOpen: boolean;
  passwordError: string;
  loadErrorNotice?: string | null;
  renderInterruption?: string;
  onDismissLoadError?: () => void;
  replyDrafts?: ReadonlyMap<string, string>;
  onReplyDraftChange?: (parentId: string, value: string) => void;
  locale?: "en" | "ko";
  warningsExpanded?: boolean;
  warningsDismissed?: boolean;
  onToggleWarnings?: () => void;
  onDismissWarnings?: () => void;
  redacting: boolean;
  viewMode: ViewMode;
  theme: "light" | "dark" | "high-contrast";
  fileAccept?: string;
  disabledElements?: string[];
  customHeaderItems?: CustomHeaderItem[];
  activeCustomPanel?: CustomPanelDefinition | null;
  onCloseCustomPanel?: () => void;
  pageTexts: Map<number, PageTextContent>;
  pageFormFields: Map<number, FormField[]>;
  disableForms?: boolean;
  disableTextSelection?: boolean;
  permissions?: EffectiveUiPermissions;
  supportsRedaction?: boolean;
  readOnly?: boolean;
  pageLinks: Map<number, PageLink[]>;
  linkOptions?: LinkLayerOptions;
  onFormFieldChange: FormFieldChangeHandler;
  search: SearchController;
  annotations: AnnotationController;
  edits?: AnnotationEdits;
  onToggleSidebar: () => void;
  onSelectSidebarTab: (tab: SidebarTab) => void;
  onToggleSearch: () => void;
  onOpenFileClick: () => void;
  onFileInputChange: (event: Event) => void;
  onMergePdfClick: () => void;
  onMergePdfFile: (event: Event) => void;
  onSavePdf: (trigger: HTMLButtonElement, include?: boolean, generic?: boolean) => void;
  onFlattenPdf: (trigger: HTMLButtonElement, generic?: boolean) => void;
  onDropFile: (file: File) => void;
  onGoToPage: (pageNumber: number) => void;
  onRotatePage: (pageIndex: number) => void;
  onMovePage: (fromIndex: number, toIndex: number) => void;
  onDeletePage: (pageIndex: number, trigger: HTMLButtonElement) => void;
  onExtractPage: (index: number, trigger: HTMLButtonElement, generic?: boolean) => void;
  onZoomChange: (delta: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onRotate: () => void;
  onPrint: (trigger: HTMLButtonElement, genericPrintTitle?: boolean) => void;
  onToggleTheme: () => void;
  onSearchQueryChange: (query: string) => void;
  onToggleWholeWord: () => void;
  onToggleRegex: () => void;
  onSearchSubmit: () => void;
  onSearchNext: () => void;
  onSearchPrev: () => void;
  onRedactMatches: (trigger: HTMLButtonElement) => void;
  onSearchClose: () => void;
  onSelectTool: (tool: AnnotationTool) => void;
  onStampPresetChange: (preset: StampPreset) => void;
  onAddWatermark: () => void;
  onNoteTextChange: (text: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteAnnotation: () => void;
  onApplyRedactions: () => void;
  onExportXfdf: (trigger: HTMLButtonElement) => void;
  onImportXfdfClick: () => void;
  onImportXfdfFile: (event: Event) => void;
  onSelectAnnotation: (id: string | null) => void;
  onAnnotPointerStart: (pageIndex: number, point: AnnotationPoint, pressure?: number) => void;
  onAnnotPointerMove: (point: AnnotationPoint, pressure?: number) => void;
  onAnnotPointerEnd: (cancelled?: boolean) => void;
  onReviewFilterTypeChange: (value: string) => void;
  onReviewFilterStatusChange: (value: string) => void;
  onReviewFilterAuthorChange: (value: string) => void;
  onJumpToAnnotation: (annot: Annotation) => void;
  onSetAnnotationStatus: (id: string, status: AnnotationStatus) => void;
  onSubmitReply: (parentId: string, contents: string) => void;
  onSignatureApply: (dataUrl: string) => void;
  onSignatureClose: () => void;
  onToggleSignaturePanel: () => void;
  onCloseSignaturePanel: () => void;
  onPasswordSubmit: (password: string) => void;
  onPasswordCancel: () => void;
}

export function renderViewerShell(props: ViewerShellProps): TemplateResult {
  const { viewerState: st, messages, sidebarOpen, sidebarTab, searchOpen, theme } = props;
  const doc = st?.document ?? null;
  const disabledSet = new Set(props.disabledElements ?? []);
  const { readOnly, annotationsSupported, redactDisabled } = shellAccess(props);

  return html`
    <div
      class="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label=${messages.a11yStatusRegion}
    >${computeLiveStatus(st, messages)}</div>
    ${renderViewerToolbar({
      trustedTypesPolicy: props.trustedTypesPolicy,
      onModuleError: props.onModuleError,
      viewerState: st,
      messages,
      sidebarOpen,
      searchOpen,
      viewMode: props.viewMode,
      theme,
      readOnly,
      permissions: props.permissions,
      fileAccept: props.fileAccept,
      disabledElements: disabledSet,
      customHeaderItems: props.customHeaderItems,
      signatureReport: props.signatureReport,
      signaturePanelOpen: props.signaturePanelOpen,
      pdfLayers: props.pdfLayers,
      pdfLayerLimitExceeded: props.pdfLayerLimitExceeded,
      pdfAttachments: props.pdfAttachments,
      encryptStatus: props.encryptStatus,
      encryptError: props.encryptError,
      onLayerToggle: props.onLayerToggle,
      onLayerShowAll: props.onLayerShowAll,
      onLayerHideAll: props.onLayerHideAll,
      onEncryptSave: props.onEncryptSave,
      onToggleSignaturePanel: props.onToggleSignaturePanel,
      onToggleSidebar: props.onToggleSidebar,
      onToggleSearch: props.onToggleSearch,
      onOpenFileClick: props.onOpenFileClick,
      onFileInputChange: props.onFileInputChange,
      onMergePdfClick: props.onMergePdfClick,
      onMergePdfFile: props.onMergePdfFile,
      onSavePdf: props.onSavePdf,
      onFlattenPdf: props.onFlattenPdf,
      onGoToPage: props.onGoToPage,
      onZoomChange: props.onZoomChange,
      onFitWidth: props.onFitWidth,
      onFitPage: props.onFitPage,
      onViewModeChange: props.onViewModeChange,
      onRotate: props.onRotate,
      onPrint: props.onPrint,
      onToggleTheme: props.onToggleTheme,
    })}
    ${renderSignaturePopover(props.signatureReport, props.signaturePanelOpen, messages, props.onCloseSignaturePanel)}
    ${
      st?.loading && st.loadProgress
        ? html`
            <div
              class="load-progress"
              role="progressbar"
              aria-label=${messages.downloading}
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow=${st.loadProgress.ratio !== null ? Math.round(st.loadProgress.ratio * 100) : nothing}
            >
              <div
                class="load-progress-bar"
                ${elementStyle({ width: `${st.loadProgress.ratio !== null ? Math.round(st.loadProgress.ratio * 100) : 35}%` })}
              ></div>
            </div>
          `
        : nothing
    }
      ${renderLoadErrorBanner(props)}
      ${renderDocumentWarningsBanner({
        warnings: doc?.warnings,
        expanded: Boolean(props.warningsExpanded),
        dismissed: Boolean(props.warningsDismissed),
        messages,
        onToggleExpand: () => props.onToggleWarnings?.(),
        onDismiss: () => props.onDismissWarnings?.(),
      })}
    ${
      doc && !disabledSet.has("annotations")
        ? renderAnnotationToolbar({
            ...annotationToolbarState(props.annotations),
            edits: props.edits,
            permissions: props.permissions,
            redacting: props.redacting,
            annotationsSupported,
            xfdfExportSupported: doc.mimeType === "application/pdf",
            messages,
            onSelectTool: props.onSelectTool,
            onStampPresetChange: props.onStampPresetChange,
            onAddWatermark: props.onAddWatermark,
            onNoteTextChange: props.onNoteTextChange,
            onUndo: props.onUndo,
            onRedo: props.onRedo,
            onDelete: props.onDeleteAnnotation,
            onApplyRedactions: props.onApplyRedactions,
            onExportXfdf: props.onExportXfdf,
            onImportXfdfClick: props.onImportXfdfClick,
            onImportXfdfFile: props.onImportXfdfFile,
          })
        : nothing
    }
    ${
      searchOpen
        ? renderSearchBar({
            ...searchBarState(props.search, props.locale),
            readOnly: redactDisabled,
            messages,
            onQueryChange: props.onSearchQueryChange,
            onToggleWholeWord: props.onToggleWholeWord,
            onToggleRegex: props.onToggleRegex,
            onSubmitSearch: props.onSearchSubmit,
            onNext: props.onSearchNext,
            onPrev: props.onSearchPrev,
            onRedactMatches: props.onRedactMatches,
            onClose: props.onSearchClose,
          })
        : nothing
    }
    <div
      class="body"
      @dragover=${(e: DragEvent) => e.preventDefault()}
      @drop=${(e: DragEvent) => {
        e.preventDefault();
        if (e.dataTransfer?.files?.[0]) props.onDropFile(e.dataTransfer.files[0]);
      }}
    >
      ${
        sidebarOpen && !disabledSet.has("sidebar")
          ? renderViewerSidebar({
              document: doc,
              messages,
              linkOptions: props.linkOptions,
              currentPage: st?.currentPage ?? 1,
              rotation: st?.rotation,
              activeTab: sidebarTab,
              readOnly,
              permissions: props.permissions,
              thumbWindowCenterPage: props.thumbWindowCenterPage,
              onThumbScroll: props.onThumbScroll,
              onThumbFocus: props.onThumbFocus,
              reviewPanel: {
                permissions: props.annotations.permissions,
                annotations: props.annotations.getFilteredAnnotations(),
                repliesByParent: props.annotations.getRepliesMap(),
                selectedId: props.annotations.selectedId,
                filterType: props.annotations.filterType,
                filterStatus: props.annotations.filterStatus,
                filterAuthor: props.annotations.filterAuthor,
                replyDrafts: props.replyDrafts,
                onReplyDraftChange: props.onReplyDraftChange,
                onFilterTypeChange: props.onReviewFilterTypeChange,
                onFilterStatusChange: props.onReviewFilterStatusChange,
                onFilterAuthorChange: props.onReviewFilterAuthorChange,
                onJumpToAnnotation: props.onJumpToAnnotation,
                onStatusChange: props.onSetAnnotationStatus,
                onSubmitReply: props.onSubmitReply,
              },
              onSelectTab: props.onSelectSidebarTab,
              onGoToPage: props.onGoToPage,
              onRotatePage: props.onRotatePage,
              onMovePage: props.onMovePage,
              onDeletePage: props.onDeletePage,
              onExtractPage: props.onExtractPage,
            })
          : nothing
      }
      <main class="viewport view-${props.viewMode}" part="viewport" tabindex="-1"
        @copy=${(event: ClipboardEvent) => copyPageSelection(event, props)}>
        ${renderViewerViewport({
          viewerState: st,
          locale: props.locale,
          loadErrorNotice: props.loadErrorNotice,
          loadingLabel: messages.loadingDocument,
          emptyHint: resolveEmptyHint(messages, props.fileAccept, props.locale),
          pageTexts: props.pageTexts,
          pageFormFields: props.pageFormFields,
          disableForms: props.disableForms,
          pageLinks: props.pageLinks,
          linkOptions: props.linkOptions,
          viewMode: props.viewMode,
          onGoToPage: props.onGoToPage,
          onFormFieldChange: props.onFormFieldChange,
          search: props.search,
          annotations: props.annotations,
          edits: props.edits,
          annotationHandlers: {
            onSelectAnnotation: props.onSelectAnnotation,
            onPointerStart: props.onAnnotPointerStart,
            onPointerMove: props.onAnnotPointerMove,
            onPointerEnd: props.onAnnotPointerEnd,
          },
        })}
      </main>
      ${
        props.activeCustomPanel
          ? html`
              <aside
                class="custom-panel"
                part="custom-panel"
                data-custom-panel=${props.activeCustomPanel.id}
                aria-label=${props.activeCustomPanel.title}
              >
                <div class="custom-panel-header">
                  <strong>${props.activeCustomPanel.title}</strong>
                  <button type="button" @click=${() => props.onCloseCustomPanel?.()}>×</button>
                </div>
                ${props.activeCustomPanel.render()}
              </aside>
            `
          : nothing
      }
    </div>
    ${
      props.signatureModalOpen
        ? viewerModule(
            "signature",
            props,
            html`<vellum-signature-modal
              .messages=${messages}
              @signature-apply=${(e: CustomEvent<{ dataUrl: string }>) =>
                props.onSignatureApply(e.detail.dataUrl)}
              @signature-close=${props.onSignatureClose}
            ></vellum-signature-modal>`,
            props.onSignatureClose,
          )
        : nothing
    }
    ${
      props.passwordModalOpen
        ? viewerModule(
            "password",
            props,
            html`<vellum-password-modal
              .messages=${messages}
              .errorMessage=${props.passwordError}
              @password-submit=${(e: CustomEvent<{ password: string }>) =>
                props.onPasswordSubmit(e.detail.password)}
              @password-cancel=${props.onPasswordCancel}
            ></vellum-password-modal>`,
            props.onPasswordCancel,
          )
        : nothing
    }
  `;
}
