import {
  type DocumentSource,
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  importBundled,
  type PdfAttachment,
  type PdfLayer,
  type VellumEngine,
} from "@vellum/core";
import type { ViewMode } from "../components/viewer-toolbar.js";
import {
  computeAnchoredZoomScrollTop,
  estimatePageAtScrollTop,
} from "../components/viewer-viewport.js";
import { scaleScrollForZoomAnchor } from "./viewport-dom.js";
import type { ViewportRenderController } from "./viewport-render-controller.js";
import { computeVisiblePageNumber } from "./viewport-scroll.js";

/** Extracts OCG layers and embedded attachments, decrypting unlocked password PDFs first (#407, #534). */
export async function extractPdfToolsMetadata(
  source: DocumentSource,
  engine: VellumEngine,
): Promise<{ pdfLayers: PdfLayer[]; pdfAttachments: PdfAttachment[] }> {
  try {
    let bytes: Uint8Array;
    if (source instanceof Uint8Array) bytes = source;
    else if (source instanceof ArrayBuffer) bytes = new Uint8Array(source);
    else if (typeof Blob !== "undefined" && source instanceof Blob) {
      bytes = new Uint8Array(await source.arrayBuffer());
    } else {
      bytes = await engine.saveDocument();
    }
    if (hasTrailerEncryptBytes(bytes) || hasPdfByteToken(bytes, "/Encrypt <<")) {
      bytes = await engine.saveDocument({
        removeSecurity: true,
        allowBreakingSignatures: true,
      });
    }
    const [{ extractPdfLayers }, { extractPdfAttachments }] = await Promise.all([
      importBundled(
        engine.trustedTypesPolicy,
        import.meta.url,
        "./layers.js",
        () => import("@vellum/core/layers"),
      ),
      importBundled(
        engine.trustedTypesPolicy,
        import.meta.url,
        "./attachments.js",
        () => import("@vellum/core/attachments"),
      ),
    ]);
    const [pdfLayers, pdfAttachments] = await Promise.all([
      Promise.resolve(extractPdfLayers(bytes)),
      extractPdfAttachments(bytes),
    ]);
    return { pdfLayers, pdfAttachments };
  } catch {
    return { pdfLayers: [], pdfAttachments: [] };
  }
}

/** Applies a zoom update while keeping the focal viewport anchor and current page synced (#422). */
export function applyZoomWithAnchor(params: {
  nextZoom: number;
  anchor?: { x: number; y: number };
  engine: VellumEngine;
  renderRoot: DocumentFragment | HTMLElement;
  renderer: ViewportRenderController;
  viewMode: ViewMode;
  updateComplete: Promise<boolean>;
  setupObserver: (force: boolean) => void;
  emitPageChange: (page: number) => void;
}): void {
  const { engine, renderRoot, renderer, viewMode } = params;
  const st = engine.getState();
  const viewport = renderRoot.querySelector<HTMLElement>(".viewport");
  const oldZoom = st.zoom;
  const prevScrollTop = viewport?.scrollTop ?? 0;
  const prevScrollLeft = viewport?.scrollLeft ?? 0;
  engine.setZoom(params.nextZoom);
  const newZoom = engine.getState().zoom;
  renderer.clearPageCache();
  void params.updateComplete.then(() => {
    const vp = renderRoot.querySelector<HTMLElement>(".viewport");
    const pages = st.document?.pages ?? [];
    if (vp) {
      if (pages.length > 0 && viewMode !== "single" && oldZoom > 0 && newZoom > 0) {
        vp.scrollTop = computeAnchoredZoomScrollTop(
          pages,
          oldZoom,
          newZoom,
          st.rotation,
          viewMode,
          prevScrollTop,
          vp.clientHeight,
          params.anchor?.y,
        );
        const ratio = newZoom / oldZoom;
        const ax = params.anchor?.x ?? vp.clientWidth / 2;
        vp.scrollLeft = Math.max(0, Math.round((prevScrollLeft + ax) * ratio - ax));
      } else {
        scaleScrollForZoomAnchor(
          vp,
          oldZoom,
          newZoom,
          prevScrollTop,
          prevScrollLeft,
          params.anchor,
        );
      }
    }
    params.setupObserver(true);
    const nextState = engine.getState();
    if (nextState.document) {
      void renderer.renderThumbnails(renderRoot, nextState.document, engine, nextState.rotation);
      if (vp) {
        const detected = computeVisiblePageNumber(vp, (top, h) =>
          estimatePageAtScrollTop(top, h, nextState.document?.pages ?? [], nextState, viewMode),
        );
        if (detected !== null && detected !== nextState.currentPage) {
          engine.setCurrentPage(detected);
          params.emitPageChange(detected);
        }
      }
    }
  });
}
