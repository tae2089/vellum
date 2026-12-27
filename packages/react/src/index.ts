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
import { type ViewerOptions, viewerAttributes } from "./viewer-options.js";

export interface VellumViewerProps extends ViewerOptions {
  src?: DocumentSource;
  maskAuthors?: boolean;
  maskFormValues?: boolean;
  redactionFillColor?: string;
  redactionOutlineColor?: string;
  minRsaKeyBits?: number;
  minEcKeyBits?: number;
  requireRevocationCheck?: boolean;
  onDocumentLoad?: (doc: DocumentInfo) => void;
  onPageChange?: (page: number) => void;
  onMaskAuthorsChange?: (maskAuthors: boolean) => void;
  onMaskFormValuesChange?: (maskFormValues: boolean) => void;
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
  function VellumViewer(props, ref) {
    const {
      src,
      trustedTypesPolicy,
      minRsaKeyBits,
      minEcKeyBits,
      requireRevocationCheck,
      onDocumentLoad,
      onPageChange,
      onMaskAuthorsChange,
      onMaskFormValuesChange,
      onError,
      onDiagnostic,
    } = props;
    const elRef = useRef<VellumViewerElement | null>(null);
    const prevSrcRef = useRef<DocumentSource | undefined>(undefined);

    // React 18 stringifies custom element attributes. Set the policy object
    // directly and delay the initial URL until both policy and listeners are ready.
    useLayoutEffect(() => {
      if (elRef.current) elRef.current.trustedTypesPolicy = trustedTypesPolicy;
    }, [trustedTypesPolicy]);

    useLayoutEffect(() => {
      const el = elRef.current;
      if (!el) return;
      el.minRsaKeyBits = minRsaKeyBits;
      el.minEcKeyBits = minEcKeyBits;
      el.requireRevocationCheck = Boolean(requireRevocationCheck);
    }, [minRsaKeyBits, minEcKeyBits, requireRevocationCheck]);

    useLayoutEffect(() => {
      const el = elRef.current;
      if (!el) return;

      const handleLoad = (e: Event) => {
        onDocumentLoad?.((e as CustomEvent<DocumentInfo>).detail);
      };
      const handlePage = (e: Event) => {
        onPageChange?.((e as CustomEvent<{ page: number }>).detail.page);
      };
      const handleMaskAuthors = (e: Event) => {
        onMaskAuthorsChange?.((e as CustomEvent<{ maskAuthors: boolean }>).detail.maskAuthors);
      };
      const handleMaskFormValues = (e: Event) => {
        onMaskFormValuesChange?.(
          (e as CustomEvent<{ maskFormValues: boolean }>).detail.maskFormValues,
        );
      };
      const handleError = (e: Event) => {
        onError?.((e as CustomEvent<{ message: string }>).detail.message);
      };
      const handleDiagnostic = (e: Event) => {
        onDiagnostic?.((e as CustomEvent<VellumDiagnosticSummary>).detail);
      };

      el.addEventListener("document-load", handleLoad);
      el.addEventListener("page-change", handlePage);
      if (onMaskAuthorsChange) el.addEventListener("mask-authors-change", handleMaskAuthors);
      if (onMaskFormValuesChange)
        el.addEventListener("mask-form-values-change", handleMaskFormValues);
      if (onError) el.addEventListener("viewer-error", handleError);
      if (onDiagnostic) el.addEventListener("viewer-diagnostic", handleDiagnostic);
      return () => {
        el.removeEventListener("document-load", handleLoad);
        el.removeEventListener("page-change", handlePage);
        if (onMaskAuthorsChange) el.removeEventListener("mask-authors-change", handleMaskAuthors);
        if (onMaskFormValuesChange)
          el.removeEventListener("mask-form-values-change", handleMaskFormValues);
        if (onError) el.removeEventListener("viewer-error", handleError);
        if (onDiagnostic) el.removeEventListener("viewer-diagnostic", handleDiagnostic);
      };
    }, [
      onDocumentLoad,
      onPageChange,
      onMaskAuthorsChange,
      onMaskFormValuesChange,
      onError,
      onDiagnostic,
    ]);

    useLayoutEffect(() => {
      if (elRef.current) elRef.current.src = typeof src === "string" ? src : "";
    }, [src]);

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
      ...viewerAttributes(props),
      "mask-authors": props.maskAuthors ? "" : undefined,
      "mask-form-values": props.maskFormValues ? "" : undefined,
      "redaction-fill-color": props.redactionFillColor,
      "redaction-outline-color": props.redactionOutlineColor,
      "min-rsa-key-bits":
        props.minRsaKeyBits !== undefined ? String(props.minRsaKeyBits) : undefined,
      "min-ec-key-bits": props.minEcKeyBits !== undefined ? String(props.minEcKeyBits) : undefined,
      "require-revocation-check": props.requireRevocationCheck ? "" : undefined,
    });
  },
);

export type { TrustedTypesPolicyLike } from "@vellum/ui/viewer";
export type { DocumentInfo, DocumentSource, VellumDiagnosticSummary, VellumLocale, ViewerTheme };
