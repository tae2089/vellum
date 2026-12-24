import type {
  AnnotationPoint,
  DocumentSource,
  FormField,
  PageTextContent,
  SearchMatch,
  VellumEngine,
  VellumUiMessages,
  ViewerState,
} from "@vellum/core";
import type { FormFieldChangeHandler } from "../components/form-layer.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { SidebarTab } from "../components/viewer-sidebar.js";
import type { AnnotationController } from "./annotation-controller.js";
import { readSelectedTextFile, takeSelectedFile } from "./document-io.js";
import { printDocumentHighDpi } from "./print-controller.js";
import type { SearchController } from "./search-controller.js";

export interface ViewerShellHost {
  viewerState: ViewerState;
  messages: VellumUiMessages;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  searchOpen: boolean;
  signatureModalOpen: boolean;
  passwordModalOpen: boolean;
  passwordError: string;
  redacting: boolean;
  theme: "light" | "dark";
  pageTexts: Map<number, PageTextContent>;
  pageFormFields: Map<number, FormField[]>;
  onFormFieldChange: FormFieldChangeHandler;
  search: SearchController;
  annotations: AnnotationController;
  engine: VellumEngine;
  toggleSidebar: () => void;
  selectSidebarTab: (tab: SidebarTab) => void;
  toggleSearch: () => void;
  toggleTheme: () => void;
  pickFile: (selector: string) => void;
  loadDocument: (source: DocumentSource) => Promise<void>;
  mergeDocument: (source: DocumentSource) => Promise<void>;
  savePdf: () => void;
  flattenPdf: () => void;
  goToPage: (pageNumber: number) => void;
  runPageMutation: (op: () => Promise<unknown>) => Promise<void>;
  triggerRerender: () => void;
  handleFitWidth: () => void;
  runSearch: () => Promise<void>;
  focusSearchMatch: (match: SearchMatch | null) => void;
  closeSearch: () => void;
  openSignatureModal: () => void;
  applySignature: (dataUrl: string) => void;
  closeSignatureModal: () => void;
  submitPassword: (password: string) => void;
  cancelPassword: () => void;
  emitMutation: (promise: Promise<unknown>) => void;
  applyRedactions: () => Promise<unknown>;
  exportXfdf: () => void;
  importXfdf: (xml: string) => Promise<number>;
  emitError: (err: unknown) => void;
  handleAnnotPointerStart: (pageIndex: number, point: AnnotationPoint) => void;
  handleAnnotPointerEnd: () => void;
  requestUpdate: () => void;
}

export function buildViewerShellProps(host: ViewerShellHost): ViewerShellProps {
  return {
    viewerState: host.viewerState,
    messages: host.messages,
    sidebarOpen: host.sidebarOpen,
    sidebarTab: host.sidebarTab,
    searchOpen: host.searchOpen,
    signatureModalOpen: host.signatureModalOpen,
    passwordModalOpen: host.passwordModalOpen,
    passwordError: host.passwordError,
    redacting: host.redacting,
    theme: host.theme,
    pageTexts: host.pageTexts,
    pageFormFields: host.pageFormFields,
    onFormFieldChange: host.onFormFieldChange,
    search: host.search,
    annotations: host.annotations,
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
      const file = takeSelectedFile(e);
      if (file) void host.mergeDocument(file);
    },
    onSavePdf: host.savePdf,
    onFlattenPdf: host.flattenPdf,
    onDropFile: (file) => void host.loadDocument(file),
    onGoToPage: host.goToPage,
    onRotatePage: (p) => void host.runPageMutation(() => host.engine.rotatePage(p, 90)),
    onMovePage: (from, to) => void host.runPageMutation(() => host.engine.movePage(from, to)),
    onDeletePage: (p) => void host.runPageMutation(() => host.engine.deletePage(p)),
    onZoomChange: (d) => {
      host.engine.setZoom(host.viewerState.zoom + d);
      host.triggerRerender();
    },
    onFitWidth: host.handleFitWidth,
    onRotate: () => {
      host.engine.rotateClockwise();
      host.triggerRerender();
    },
    onPrint: () =>
      void printDocumentHighDpi(host.engine, { rotation: host.viewerState.rotation }).catch((err) =>
        host.emitError(err),
      ),
    onToggleTheme: host.toggleTheme,
    onSearchQueryChange: (q) => {
      host.search.query = q;
      host.search.hasSearched = false;
      host.requestUpdate();
    },
    onSearchSubmit: () => void host.runSearch(),
    onSearchNext: () => {
      host.focusSearchMatch(host.search.nextMatch());
      host.requestUpdate();
    },
    onSearchPrev: () => {
      host.focusSearchMatch(host.search.prevMatch());
      host.requestUpdate();
    },
    onSearchClose: host.closeSearch,
    onSelectTool: (tool) => {
      if (tool === "signature") {
        host.openSignatureModal();
        return;
      }
      host.annotations.setTool(tool);
      host.requestUpdate();
    },
    onSignatureApply: host.applySignature,
    onSignatureClose: host.closeSignatureModal,
    onPasswordSubmit: host.submitPassword,
    onPasswordCancel: host.cancelPassword,
    onNoteTextChange: (text) => {
      host.annotations.noteText = text;
    },
    onUndo: () => host.emitMutation(host.annotations.undo(host.engine)),
    onRedo: () => host.emitMutation(host.annotations.redo(host.engine)),
    onDeleteAnnotation: () => host.emitMutation(host.annotations.removeSelected(host.engine)),
    onApplyRedactions: () => void host.applyRedactions().catch(() => undefined),
    onExportXfdf: host.exportXfdf,
    onImportXfdfClick: () => host.pickFile("#xfdf-picker"),
    onImportXfdfFile: (e) =>
      readSelectedTextFile(
        e,
        (xml) => host.importXfdf(xml),
        (err) => host.emitError(err),
      ),
    onSelectAnnotation: (id) => {
      host.annotations.selectAnnotation(id);
      host.requestUpdate();
    },
    onAnnotPointerStart: host.handleAnnotPointerStart,
    onAnnotPointerMove: (pt) => {
      if (host.annotations.moveDraft(pt, host.viewerState.rotation)) host.requestUpdate();
    },
    onAnnotPointerEnd: host.handleAnnotPointerEnd,
  };
}

export function isInvalidPasswordError(
  err: unknown,
  fallbackCode: string | null | undefined,
): boolean {
  const code = (err as { code?: string } | null)?.code ?? fallbackCode;
  return code === "INVALID_PASSWORD";
}
