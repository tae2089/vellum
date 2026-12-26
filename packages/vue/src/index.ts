import { defineComponent, getCurrentInstance, h, onMounted, type PropType, ref, watch } from "vue";
import "@vellum/ui/viewer";
import type {
  DocumentInfo,
  DocumentSource,
  VellumDiagnosticSummary,
  VellumLocale,
  VellumViewerElement,
  ViewerTheme,
} from "@vellum/ui/viewer";

export const VellumViewer = defineComponent({
  name: "VellumViewer",
  props: {
    src: {
      type: [String, Object] as PropType<DocumentSource | undefined>,
      default: undefined,
    },
    assetsPath: {
      type: String,
      default: "/vellum-assets",
    },
    allowedAssetOrigins: {
      type: Array as PropType<readonly string[] | undefined>,
      default: undefined,
    },
    theme: {
      type: String as PropType<ViewerTheme>,
      default: "light",
    },
    locale: {
      type: String as PropType<VellumLocale>,
      default: "en",
    },
    disableForms: { type: Boolean, default: false },
    disableTextSelection: { type: Boolean, default: false },
    keepSelectedTool: { type: Boolean, default: false },
    disableContextMenu: { type: Boolean, default: false },
    redactionFillColor: { type: String, default: undefined },
    redactionOutlineColor: { type: String, default: undefined },
    maxDocumentBytes: { type: Number, default: undefined },
  },
  emits: {
    "document-load": (_doc: DocumentInfo) => true,
    "page-change": (_page: number) => true,
    error: (_message: string) => true,
    diagnostic: (_summary: VellumDiagnosticSummary) => true,
  },
  setup(props, { emit, expose }) {
    const viewerRef = ref<VellumViewerElement | null>(null);
    const instance = getCurrentInstance();
    const handleError = (event: CustomEvent<{ message: string }>) => {
      // Declared emit listeners are excluded from attrs. Read the current listeners at
      // event time so a summary-only subscription never forwards raw text to Vue.
      const listeners = instance?.vnode.props;
      if (listeners?.onError || listeners?.onErrorOnce) emit("error", event.detail.message);
    };

    onMounted(() => {
      if (props.src && typeof props.src !== "string") {
        void viewerRef.value?.loadDocument(props.src);
      }
    });

    watch(
      () => props.src,
      (next, prev) => {
        if (next && typeof next !== "string") {
          void viewerRef.value?.loadDocument(next);
        } else if (!next && prev && typeof prev !== "string") {
          viewerRef.value?.clearDocument?.();
        }
      },
    );

    expose({
      loadDocument: (source: DocumentSource) => viewerRef.value?.loadDocument(source),
      goToPage: (pageNumber: number) => viewerRef.value?.goToPage(pageNumber),
    });

    return () =>
      h("vellum-viewer", {
        ref: viewerRef,
        "assets-path": props.assetsPath,
        "allowed-asset-origins": props.allowedAssetOrigins?.join(","),
        "disable-forms": props.disableForms ? "" : undefined,
        "disable-text-selection": props.disableTextSelection ? "" : undefined,
        "keep-selected-tool": props.keepSelectedTool ? "" : undefined,
        "disable-context-menu": props.disableContextMenu ? "" : undefined,
        "redaction-fill-color": props.redactionFillColor,
        "redaction-outline-color": props.redactionOutlineColor,
        "max-document-bytes":
          props.maxDocumentBytes !== undefined ? String(props.maxDocumentBytes) : undefined,
        theme: props.theme,
        locale: props.locale,
        src: typeof props.src === "string" ? props.src : undefined,
        style: { width: "100%", height: "100%" },
        onDocumentLoad: (e: CustomEvent<DocumentInfo>) => emit("document-load", e.detail),
        onPageChange: (e: CustomEvent<{ page: number }>) => emit("page-change", e.detail.page),
        onViewerError: handleError,
        onViewerDiagnostic: (e: CustomEvent<VellumDiagnosticSummary>) =>
          emit("diagnostic", e.detail),
      });
  },
});

export type { DocumentInfo, DocumentSource, VellumDiagnosticSummary, VellumLocale, ViewerTheme };
