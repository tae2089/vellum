import type {
  Annotation,
  AnnotationPoint,
  AnnotationStatus,
  FormField,
  PageLink,
  PageTextContent,
  PdfAttachment,
  PdfEncryptionOptions,
  PdfLayer,
  PdfSignatureReport,
  VellumUiMessages,
  ViewerState,
} from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AnnotationController, AnnotationTool } from "../controllers/annotation-controller.js";
import type { StampPreset } from "../controllers/annotation-presets.js";
import type { SearchController } from "../controllers/search-controller.js";
import type { CustomHeaderItem, CustomPanelDefinition } from "../controllers/ui-customization.js";
import { renderAnnotationToolbar } from "./annotation-toolbar.js";
import type { FormFieldChangeHandler } from "./form-layer.js";
import { renderSearchBar } from "./search-bar.js";
import { renderSignaturePopover } from "./signature-status.js";
import { renderLoadErrorBanner, resolveEmptyHint } from "./viewer-notices.js";
import { renderViewerSidebar, type SidebarTab } from "./viewer-sidebar.js";
import { renderViewerToolbar, type ViewMode } from "./viewer-toolbar.js";
import { renderViewerViewport } from "./viewer-viewport.js";
import { renderDocumentWarningsBanner } from "./warning-banner.js";

export interface ViewerShellProps {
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
  pdfLayers?: PdfLayer[];
  pdfAttachments?: PdfAttachment[];
  encryptStatus?: string;
  encryptError?: string;
  onLayerToggle?: (id: string, visible: boolean) => void;
  onLayerShowAll?: () => void;
  onLayerHideAll?: () => void;
  onEncryptSave?: (options: PdfEncryptionOptions) => void;
  passwordModalOpen: boolean;
  passwordError: string;
  loadErrorNotice?: string | null;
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
  pageLinks: Map<number, PageLink[]>;
  onFormFieldChange: FormFieldChangeHandler;
  search: SearchController;
  annotations: AnnotationController;
  onToggleSidebar: () => void;
  onSelectSidebarTab: (tab: SidebarTab) => void;
  onToggleSearch: () => void;
  onOpenFileClick: () => void;
  onFileInputChange: (event: Event) => void;
  onMergePdfClick: () => void;
  onMergePdfFile: (event: Event) => void;
  onSavePdf: () => void;
  onFlattenPdf: () => void;
  onDropFile: (file: File) => void;
  onGoToPage: (pageNumber: number) => void;
  onRotatePage: (pageIndex: number) => void;
  onMovePage: (fromIndex: number, toIndex: number) => void;
  onDeletePage: (pageIndex: number) => void;
  onExtractPage: (pageIndex: number) => void;
  onZoomChange: (delta: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onRotate: () => void;
  onPrint: () => void;
  onToggleTheme: () => void;
  onSearchQueryChange: (query: string) => void;
  onToggleWholeWord: () => void;
  onToggleRegex: () => void;
  onSearchSubmit: () => void;
  onSearchNext: () => void;
  onSearchPrev: () => void;
  onRedactMatches: () => void;
  onSearchClose: () => void;
  onSelectTool: (tool: AnnotationTool) => void;
  onStampPresetChange: (preset: StampPreset) => void;
  onAddWatermark: () => void;
  onNoteTextChange: (text: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteAnnotation: () => void;
  onApplyRedactions: () => void;
  onExportXfdf: () => void;
  onImportXfdfClick: () => void;
  onImportXfdfFile: (event: Event) => void;
  onSelectAnnotation: (id: string | null) => void;
  onAnnotPointerStart: (pageIndex: number, point: AnnotationPoint, pressure?: number) => void;
  onAnnotPointerMove: (point: AnnotationPoint, pressure?: number) => void;
  onAnnotPointerEnd: () => void;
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

function computeLiveStatus(st: ViewerState | undefined, messages: VellumUiMessages): string {
  if (st?.loading) return messages.loadingDocument;
  if (st?.document) return `${messages.page} ${st.currentPage} of ${st.document.pageCount}`;
  return "";
}

export function renderViewerShell(props: ViewerShellProps): TemplateResult {
  const { viewerState: st, messages, sidebarOpen, sidebarTab, searchOpen, theme } = props;
  const doc = st?.document ?? null;
  const disabledSet = new Set(props.disabledElements ?? []);
  const readOnly = Boolean(props.annotations.permissions?.readOnly);

  return html`
    <div
      class="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label=${messages.a11yStatusRegion}
    >${computeLiveStatus(st, messages)}</div>
    ${renderViewerToolbar({
      viewerState: st,
      messages,
      sidebarOpen,
      searchOpen,
      viewMode: props.viewMode,
      theme,
      readOnly,
      fileAccept: props.fileAccept,
      disabledElements: disabledSet,
      customHeaderItems: props.customHeaderItems,
      signatureReport: props.signatureReport,
      signaturePanelOpen: props.signaturePanelOpen,
      pdfLayers: props.pdfLayers,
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
    ${renderSignaturePopover(
      props.signatureReport,
      props.signaturePanelOpen,
      messages,
      props.onCloseSignaturePanel,
    )}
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
                style="width: ${st.loadProgress.ratio !== null ? Math.round(st.loadProgress.ratio * 100) : 35}%"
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
            tool: props.annotations.tool,
            noteText: props.annotations.noteText,
            stampPreset: props.annotations.stampPreset,
            history: props.annotations.history,
            hasSelection: Boolean(props.annotations.selectedId),
            pendingRedactionCount: props.annotations.getPendingRedactions().length,
            redacting: props.redacting,
            annotationsSupported: doc.mimeType === "application/pdf" && !readOnly,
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
            query: props.search.query,
            activeIndex: props.search.activeIndex,
            total: props.search.total,
            hasSearched: props.search.hasSearched,
            wholeWord: props.search.wholeWord,
            regex: props.search.regex,
            readOnly,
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
              currentPage: st?.currentPage ?? 1,
              rotation: st?.rotation,
              activeTab: sidebarTab,
              readOnly,
              thumbWindowCenterPage: props.thumbWindowCenterPage,
              onThumbScroll: props.onThumbScroll,
              onThumbFocus: props.onThumbFocus,
              reviewPanel: {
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
      <main class="viewport view-${props.viewMode}" part="viewport">
        ${renderViewerViewport({
          viewerState: st,
          locale: props.locale,
          loadErrorNotice: props.loadErrorNotice,
          loadingLabel: messages.loadingDocument,
          emptyHint: resolveEmptyHint(messages, props.fileAccept, props.locale),
          pageTexts: props.pageTexts,
          pageFormFields: props.pageFormFields,
          pageLinks: props.pageLinks,
          viewMode: props.viewMode,
          onGoToPage: props.onGoToPage,
          onFormFieldChange: props.onFormFieldChange,
          search: props.search,
          annotations: props.annotations,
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
                style="width:260px;flex-shrink:0;border-left:1px solid var(--vellum-border);background:var(--vellum-surface);padding:12px;overflow:auto;"
              >
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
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
        ? (
            () => {
              void import("./signature-modal.js");
              return html`
            <vellum-signature-modal
              .messages=${messages}
              @signature-apply=${(e: CustomEvent<{ dataUrl: string }>) =>
                props.onSignatureApply(e.detail.dataUrl)}
              @signature-close=${props.onSignatureClose}
            ></vellum-signature-modal>
          `;
            }
          )()
        : nothing
    }
    ${
      props.passwordModalOpen
        ? (
            () => {
              void import("./password-modal.js");
              return html`
            <vellum-password-modal
              .messages=${messages}
              .errorMessage=${props.passwordError}
              @password-submit=${(e: CustomEvent<{ password: string }>) =>
                props.onPasswordSubmit(e.detail.password)}
              @password-cancel=${props.onPasswordCancel}
            ></vellum-password-modal>
          `;
            }
          )()
        : nothing
    }
  `;
}
