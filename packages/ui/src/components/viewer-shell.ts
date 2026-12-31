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
} from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AnnotationController, AnnotationTool } from "../controllers/annotation-controller.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import type { DraftHandlers } from "../controllers/annotation-pointer.js";
import type { StampPreset } from "../controllers/annotation-presets.js";
import type { LoadErrorProps } from "../controllers/load-failure.js";
import type { SearchController } from "../controllers/search-controller.js";
import { copyPageSelection } from "../controllers/selection-copy.js";
import type { CustomHeaderItem, CustomPanelDefinition } from "../controllers/ui-customization.js";
import { shellAccess } from "../controllers/viewer-permissions.js";
import { elementStyle } from "../styles/element-style.js";
import { annotationChrome } from "./annotation-chrome.js";
import { deselectClick, deselectPress } from "./annotation-deselect.js";
import { renderCursorStatus } from "./annotation-keyboard.js";
import { buildShellReviewPanelProps } from "./annotation-review-panel.js";
import { documentRulerChrome, syncRulerScrollLeft } from "./document-ruler.js";
import type { FormFieldChangeHandler } from "./form-layer.js";
import {
  renderFormMaskNotice,
  renderWithFormLayerOptions,
  resolveFormLayerOptions,
} from "./form-layer-options.js";
import { hwpEditChrome, resolveViewerModeSwitch } from "./hwp-edit-chrome.js";
import type { LinkLayerOptions } from "./link-layer.js";
import { renderRecoveryBanner } from "./recovery-banner.js";
import { renderSaveFailureBanner, type SaveFailureNotice } from "./save-failure-banner.js";
import { renderSearchBar, searchBarState } from "./search-bar.js";
import { renderSheetTabs } from "./sheet-tabs.js";
import { documentTools, renderToolsPanel } from "./side-panels.js";
import { renderSignaturePopover } from "./signature-status.js";
import { pageViewItems, renderViewerDock } from "./viewer-dock.js";
import { type ViewerModuleOptions, viewerModule } from "./viewer-module.js";
import { computeLiveStatus, renderLoadErrorBanner, resolveEmptyHint } from "./viewer-notices.js";
import { renderViewerSidebar, type SidebarTab } from "./viewer-sidebar.js";
import { renderViewerSignature } from "./viewer-signature.js";
import {
  renderFilePicker,
  renderViewerToolbar,
  type ViewerToolbarProps,
  type ViewerToolsState,
  type ViewMode,
} from "./viewer-toolbar.js";
import { renderViewerViewport } from "./viewer-viewport.js";
import { renderDocumentWarningsBanner } from "./warning-banner.js";
export interface ViewerShellProps extends ViewerModuleOptions, ViewerToolsState, LoadErrorProps {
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
  renderInterruption?: string;
  onDismissLoadError?: () => void;
  saveFailure?: SaveFailureNotice;
  recoveryDraftName?: string;
  onRestoreDraft?: () => void;
  onDiscardDraft?: () => void;
  replyDrafts?: ReadonlyMap<string, string>;
  onReplyDraftChange?: (parentId: string, value: string) => void;
  maskAuthors?: boolean;
  maskFormValues?: boolean;
  onMaskFormValuesChange?: (maskFormValues: boolean) => void;
  authorAliases?: ReadonlyMap<string, string>;
  onMaskAuthorsChange?: (maskAuthors: boolean) => void;
  locale?: "en" | "ko";
  warningsExpanded?: boolean;
  warningsDismissed?: boolean;
  onToggleWarnings?: () => void;
  onDismissWarnings?: () => void;
  redacting: boolean;
  hideTitle?: boolean;
  /** The app draws its own controls. */
  hideBars?: boolean;
  viewMode: ViewMode;
  theme: ViewerToolbarProps["theme"];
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
  onThemeChange: ViewerToolbarProps["onThemeChange"];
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
  onAddWatermark: import("../controllers/watermarks.js").AddWatermark;
  onNoteTextChange: (text: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteAnnotation: () => void;
  onCommentsOpenChange: (open: boolean) => void;
  onApplyRedactions: () => void;
  onExportXfdf: (trigger: HTMLButtonElement) => void;
  onImportXfdfClick: () => void;
  onImportXfdfFile: (event: Event) => void;
  onSelectAnnotation: (id: string | null) => void;
  onAnnotPointerStart: DraftHandlers["onPointerStart"];
  onAnnotPointerMove: (point: AnnotationPoint, pressure?: number) => void;
  onAnnotPointerEnd: DraftHandlers["onPointerEnd"];
  onReviewFilterTypeChange: (value: string) => void;
  onReviewFilterStatusChange: (value: string) => void;
  onReviewFilterAuthorChange: (value: string) => void;
  onJumpToAnnotation: (annot: Annotation) => void;
  onSetAnnotationStatus: (id: string, status: AnnotationStatus) => unknown;
  onSubmitReply: (parentId: string, contents: string) => unknown;
  onSignatureApply: (dataUrl: string) => void;
  onSignatureClose: () => void;
  onToggleSignaturePanel: () => void;
  onCloseSignaturePanel: () => void;
  onPasswordSubmit: (password: string) => void;
  onPasswordCancel: () => void;
}

const bar = (props: ViewerShellProps, content: unknown, instead: unknown = nothing) =>
  props.hideBars ? instead : content;

export function renderViewerShell(props: ViewerShellProps): TemplateResult {
  const { viewerState: st, messages, sidebarOpen, sidebarTab, searchOpen, theme } = props;
  const doc = st?.document ?? null;
  const disabledSet = new Set(props.disabledElements ?? []);
  const { readOnly, redactDisabled } = shellAccess(props);
  const chrome = annotationChrome(props);
  const hwpChrome = hwpEditChrome(props);
  const rulerChrome = documentRulerChrome(props);
  const modeSwitch = resolveViewerModeSwitch(chrome, hwpChrome, messages);
  const isPdf = doc?.mimeType === "application/pdf";

  const dock = { ...props, show: (id: string) => !disabledSet.has(id) };
  const formLayerOpts = resolveFormLayerOptions(props);
  return html`
    <div
      class="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label=${messages.a11yStatusRegion}
    >${computeLiveStatus(st, messages)}</div>
    ${renderCursorStatus(props.annotations.cursor, messages, props.locale)}
    ${bar(
      props,
      renderViewerToolbar({
        pageView: pageViewItems(dock),
        viewerState: st,
        messages,
        sidebarOpen,
        searchOpen,
        theme,
        hideTitle: props.hideTitle,
        mode: modeSwitch,
        ruler: rulerChrome.toggle,
        annotationMenu: chrome.menu,
        tools: documentTools(props),
        readOnly,
        permissions: props.permissions,
        locale: props.locale,
        fileAccept: props.fileAccept,
        disabledElements: disabledSet,
        customHeaderItems: props.customHeaderItems,
        signatureReport: props.signatureReport,
        signaturePanelOpen: props.signaturePanelOpen,
        onToggleSignaturePanel: props.onToggleSignaturePanel,
        onToggleSidebar: props.onToggleSidebar,
        onToggleSearch: props.onToggleSearch,
        onOpenFileClick: props.onOpenFileClick,
        onFileInputChange: props.onFileInputChange,
        onMergePdfClick: props.onMergePdfClick,
        onMergePdfFile: props.onMergePdfFile,
        onSavePdf: props.onSavePdf,
        onFlattenPdf: props.onFlattenPdf,
        onPrint: props.onPrint,
        onThemeChange: props.onThemeChange,
      }),
      renderFilePicker(props),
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
                ${elementStyle({ width: `${st.loadProgress.ratio !== null ? Math.round(st.loadProgress.ratio * 100) : 35}%` })}
              ></div>
            </div>
          `
        : nothing
    }
      ${renderFormMaskNotice(formLayerOpts)}
      ${renderLoadErrorBanner(props)}
      ${renderSaveFailureBanner(props.saveFailure, messages)}
      ${renderRecoveryBanner({ draftName: props.recoveryDraftName, messages, onRestore: props.onRestoreDraft, onDiscard: props.onDiscardDraft })}
      ${renderDocumentWarningsBanner({
        warnings: doc?.warnings,
        expanded: Boolean(props.warningsExpanded),
        dismissed: Boolean(props.warningsDismissed),
        messages,
        onToggleExpand: () => props.onToggleWarnings?.(),
        onDismiss: () => props.onDismissWarnings?.(),
      })}
    ${bar(props, chrome.strip)}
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
      ${bar(props, chrome.rail)}
      ${bar(props, hwpChrome.rail)}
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
              // The comments of a PDF are beside the page in annotate mode.
              reviewPanel: isPdf ? undefined : buildShellReviewPanelProps(props),
              onSelectTab: props.onSelectSidebarTab,
              onGoToPage: props.onGoToPage,
              onRotatePage: props.onRotatePage,
              onMovePage: props.onMovePage,
              onDeletePage: props.onDeletePage,
              onExtractPage: props.onExtractPage,
            })
          : nothing
      }
      <div class="stage">
      ${bar(props, chrome.options)}
      ${bar(props, hwpChrome.options)}
      ${bar(props, hwpChrome.banners)}
      ${bar(props, hwpChrome.inlineEditor)}${bar(props, rulerChrome.bar)}
      <main class="viewport view-${props.viewMode}" part="viewport" tabindex="-1"
        @scroll=${(e: Event) => syncRulerScrollLeft(props.annotations, e.currentTarget as HTMLElement)}
        @pointerdown=${deselectPress(props.annotations)}
        @click=${deselectClick(props.annotations, props.onSelectAnnotation)}
        @copy=${(event: ClipboardEvent) => copyPageSelection(event, props)}>
        ${renderWithFormLayerOptions(formLayerOpts, () =>
          renderViewerViewport({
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
            onOpenFileClick: disabledSet.has("openFile") ? undefined : props.onOpenFileClick,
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
              actions: chrome.actions,
            },
          }),
        )}
      </main>
      ${bar(props, renderViewerDock(dock))}
      ${bar(props, renderSheetTabs(st, messages, props.onGoToPage))}
      </div>
      ${chrome.comments}
      ${renderToolsPanel(props)}
      ${renderSignaturePopover(props.signatureReport, props.signaturePanelOpen, messages, props.onCloseSignaturePanel, props.locale)}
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
    ${bar(props, chrome.phoneBar)}
    ${props.signatureModalOpen ? viewerModule("signature", props, renderViewerSignature(props), props.onSignatureClose) : nothing}
    ${
      props.passwordModalOpen
        ? viewerModule(
            "password",
            props,
            html`<vellum-password-modal .messages=${messages} .errorMessage=${props.passwordError} @password-submit=${(e: CustomEvent<{ password: string }>) => props.onPasswordSubmit(e.detail.password)} @password-cancel=${props.onPasswordCancel}></vellum-password-modal>`,
            props.onPasswordCancel,
          )
        : nothing
    }
  `;
}
