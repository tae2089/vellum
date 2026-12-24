import React, { useEffect, useImperativeHandle, useRef } from "react";
import "@vellum/ui";
import type {
  DocumentInfo,
  DocumentSource,
  VellumLocale,
  VellumViewerElement,
  ViewerTheme,
} from "@vellum/ui";

export interface VellumViewerProps {
  src?: DocumentSource;
  assetsPath?: string;
  theme?: ViewerTheme;
  locale?: VellumLocale;
  className?: string;
  style?: React.CSSProperties;
  onDocumentLoad?: (doc: DocumentInfo) => void;
  onPageChange?: (page: number) => void;
  onError?: (message: string) => void;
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
      theme = "light",
      locale = "en",
      className,
      style,
      onDocumentLoad,
      onPageChange,
      onError,
    },
    ref,
  ) {
    const elRef = useRef<VellumViewerElement | null>(null);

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

      el.addEventListener("document-load", handleLoad);
      el.addEventListener("page-change", handlePage);
      el.addEventListener("viewer-error", handleError);
      return () => {
        el.removeEventListener("document-load", handleLoad);
        el.removeEventListener("page-change", handlePage);
        el.removeEventListener("viewer-error", handleError);
      };
    }, [onDocumentLoad, onPageChange, onError]);

    useEffect(() => {
      const el = elRef.current;
      if (!el || !src) return;
      if (typeof src !== "string") {
        void el.loadDocument(src);
      }
    }, [src]);

    return React.createElement("vellum-viewer", {
      ref: elRef,
      "assets-path": assetsPath,
      theme,
      locale,
      src: typeof src === "string" ? src : undefined,
      class: className,
      style: { display: "block", width: "100%", height: "100%", ...style },
    });
  },
);

export type { DocumentInfo, DocumentSource, VellumLocale, ViewerTheme };
