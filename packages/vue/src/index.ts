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
import { viewerAttributes, viewerProps } from "./viewer-options.js";

export const VellumViewer = defineComponent({
  name: "VellumViewer",
  props: {
    ...viewerProps,
    src: {
      type: [String, Object] as PropType<DocumentSource | undefined>,
      default: undefined,
    },
    maskAuthors: { type: Boolean, default: false },
    maskFormValues: { type: Boolean, default: false },
    redactionFillColor: { type: String, default: undefined },
    redactionOutlineColor: { type: String, default: undefined },
    minRsaKeyBits: { type: Number, default: undefined },
    minEcKeyBits: { type: Number, default: undefined },
    requireRevocationCheck: { type: Boolean, default: false },
  },
  emits: {
    "document-load": (_doc: DocumentInfo) => true,
    "page-change": (_page: number) => true,
    "mask-authors-change": (_maskAuthors: boolean) => true,
    "mask-form-values-change": (_maskFormValues: boolean) => true,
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
      // A File and its viewer options can change together in one render.
      { flush: "post" },
    );

    expose({
      loadDocument: (source: DocumentSource) => viewerRef.value?.loadDocument(source),
      goToPage: (pageNumber: number) => viewerRef.value?.goToPage(pageNumber),
    });

    return () =>
      h("vellum-viewer", {
        ref: viewerRef,
        ...viewerAttributes(props),
        "mask-authors": props.maskAuthors ? "" : undefined,
        "mask-form-values": props.maskFormValues ? "" : undefined,
        "redaction-fill-color": props.redactionFillColor,
        "redaction-outline-color": props.redactionOutlineColor,
        "min-rsa-key-bits":
          props.minRsaKeyBits !== undefined ? String(props.minRsaKeyBits) : undefined,
        "min-ec-key-bits":
          props.minEcKeyBits !== undefined ? String(props.minEcKeyBits) : undefined,
        "require-revocation-check": props.requireRevocationCheck ? "" : undefined,
        ".minRsaKeyBits": props.minRsaKeyBits,
        ".minEcKeyBits": props.minEcKeyBits,
        ".requireRevocationCheck": props.requireRevocationCheck,
        src: typeof props.src === "string" ? props.src : undefined,
        onDocumentLoad: (e: CustomEvent<DocumentInfo>) => emit("document-load", e.detail),
        onPageChange: (e: CustomEvent<{ page: number }>) => emit("page-change", e.detail.page),
        onMaskAuthorsChange: (e: CustomEvent<{ maskAuthors: boolean }>) =>
          emit("mask-authors-change", e.detail.maskAuthors),
        onMaskFormValuesChange: (e: CustomEvent<{ maskFormValues: boolean }>) =>
          emit("mask-form-values-change", e.detail.maskFormValues),
        onViewerError: handleError,
        onViewerDiagnostic: (e: CustomEvent<VellumDiagnosticSummary>) =>
          emit("diagnostic", e.detail),
      });
  },
});

export type { TrustedTypesPolicyLike } from "@vellum/ui/viewer";
export type { DocumentInfo, DocumentSource, VellumDiagnosticSummary, VellumLocale, ViewerTheme };
