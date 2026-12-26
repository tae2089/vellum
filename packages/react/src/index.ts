import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import "@vellum/ui/viewer";
import type {
  DocumentInfo,
  DocumentSource,
  VellumDiagnosticSummary,
  VellumLocale,
  VellumViewerElement,
  ViewerTheme,
} from "@vellum/ui/viewer";

export interface VellumViewerProps {
  src?: DocumentSource;
  assetsPath?: string;
  trustedRootFingerprints?: readonly string[];
  allowedAdapters?: readonly string[];
  allowedAssetOrigins?: readonly string[];
  restrictToOwnAuthor?: boolean;
  hideAddressHeaders?: boolean;
  readOnly?: boolean;
  currentUser?: string;
  memoryBudgetBytes?: number;
  theme?: ViewerTheme;
  locale?: VellumLocale;
  disableForms?: boolean;
  disableTextSelection?: boolean;
  keepSelectedTool?: boolean;
  disableContextMenu?: boolean;
  redactionFillColor?: string;
  redactionOutlineColor?: string;
  maxDocumentBytes?: number;
  className?: string;
  style?: React.CSSProperties;
  onDocumentLoad?: (doc: DocumentInfo) => void;
  onPageChange?: (page: number) => void;
  /** Receives the original viewer error message, which can include document details. */
  onError?: (message: string) => void;
  /** Receives only the SDK error code, localized default message and locale. */
  onDiagnostic?: (summary: VellumDiagnosticSummary) => void;
}

export interface VellumViewerHandle {
  loadDocument(source: DocumentSource): Promise<void>;
  goToPage(pageNumber: number): void;
  element: VellumViewerElement | null;
}

export const VellumViewer = React.forwardRef<VellumViewerHandle, VellumViewerProps>(
  function VellumViewer(
    {
      src,
      assetsPath = "/vellum-assets",
      trustedRootFingerprints,
      allowedAdapters,
      allowedAssetOrigins,
      restrictToOwnAuthor,
      hideAddressHeaders,
      readOnly,
      currentUser,
      memoryBudgetBytes,
      theme = "light",
      locale = "en",
      disableForms,
      disableTextSelection,
      keepSelectedTool,
      disableContextMenu,
      redactionFillColor,
      redactionOutlineColor,
      maxDocumentBytes,
      className,
      style,
      onDocumentLoad,
      onPageChange,
      onError,
      onDiagnostic,
    },
    ref,
  ) {
    const elRef = useRef<VellumViewerElement | null>(null);
    const prevSrcRef = useRef<DocumentSource | undefined>(undefined);

    // A URL starts loading in connectedCallback and may fail before passive effects run.
    useLayoutEffect(() => {
      const el = elRef.current;
      if (!el) return;

      const handleLoad = (e: Event) => {
        onDocumentLoad?.((e as CustomEvent<DocumentInfo>).detail);
      };
      const handlePage = (e: Event) => {
        onPageChange?.((e as CustomEvent<{ page: number }>).detail.page);
      };
      const handleError = (e: Event) => {
        onError?.((e as CustomEvent<{ message: string }>).detail.message);
      };
      const handleDiagnostic = (e: Event) => {
        onDiagnostic?.((e as CustomEvent<VellumDiagnosticSummary>).detail);
      };

      el.addEventListener("document-load", handleLoad);
      el.addEventListener("page-change", handlePage);
      if (onError) el.addEventListener("viewer-error", handleError);
      if (onDiagnostic) el.addEventListener("viewer-diagnostic", handleDiagnostic);
      return () => {
        el.removeEventListener("document-load", handleLoad);
        el.removeEventListener("page-change", handlePage);
        if (onError) el.removeEventListener("viewer-error", handleError);
        if (onDiagnostic) el.removeEventListener("viewer-diagnostic", handleDiagnostic);
      };
    }, [onDocumentLoad, onPageChange, onError, onDiagnostic]);

    useImperativeHandle(ref, () => ({
      loadDocument: async (source: DocumentSource) => {
        await elRef.current?.loadDocument(source);
      },
      goToPage: (pageNumber: number) => {
        elRef.current?.goToPage(pageNumber);
      },
      get element() {
        return elRef.current;
      },
    }));

    useEffect(() => {
      const el = elRef.current;
      const prevSrc = prevSrcRef.current;
      // StrictMode replays effects on the same element and source.
      if (!el || prevSrc === src) return;
      prevSrcRef.current = src;
      if (src && typeof src !== "string") {
        void el.loadDocument(src);
      } else if (!src && prevSrc && typeof prevSrc !== "string") {
        el.clearDocument?.();
      }
    }, [src]);

    return React.createElement("vellum-viewer", {
      ref: elRef,
      "assets-path": assetsPath,
      "trusted-root-fingerprints": trustedRootFingerprints?.join(","),
      "allowed-adapters": allowedAdapters?.join(","),
      "allowed-asset-origins": allowedAssetOrigins?.join(","),
      "restrict-to-own-author": restrictToOwnAuthor ? "" : undefined,
      "hide-address-headers": hideAddressHeaders ? "" : undefined,
      "read-only": readOnly ? "" : undefined,
      "current-user": currentUser,
      "memory-budget-bytes": memoryBudgetBytes?.toString(),
      "disable-forms": disableForms ? "" : undefined,
      "disable-text-selection": disableTextSelection ? "" : undefined,
      "keep-selected-tool": keepSelectedTool ? "" : undefined,
      "disable-context-menu": disableContextMenu ? "" : undefined,
      "redaction-fill-color": redactionFillColor,
      "redaction-outline-color": redactionOutlineColor,
      "max-document-bytes": maxDocumentBytes !== undefined ? String(maxDocumentBytes) : undefined,
      theme,
      locale,
      src: typeof src === "string" ? src : undefined,
      class: className,
      style: { width: "100%", height: "100%", ...style },
    });
  },
);

export type { DocumentInfo, DocumentSource, VellumDiagnosticSummary, VellumLocale, ViewerTheme };
