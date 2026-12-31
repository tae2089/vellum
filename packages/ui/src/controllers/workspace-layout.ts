import type { VellumViewerElement } from "../vellum-viewer.js";
import { computeFitWidthZoom } from "./viewport-dom.js";

/** A container or window where a side panel covers the document. */
export function narrow(viewer: VellumViewerElement): boolean {
  if (!viewer.isConnected) return false;
  const root = typeof viewer.getRootNode === "function" ? viewer.getRootNode() : null;
  const host = root && "host" in root ? (root as ShadowRoot).host : null;
  const container =
    host && typeof (host as HTMLElement).clientWidth === "number" ? (host as HTMLElement) : viewer;
  if (container.clientWidth > 0) return container.clientWidth <= 768;
  return viewer.ownerDocument.defaultView?.matchMedia?.("(max-width: 768px)").matches === true;
}

function fit(viewer: VellumViewerElement): void {
  if (!narrow(viewer) || !viewer.clientWidth) return;
  viewer.sidebarOpen = false;
  const state = viewer.viewerState;
  const page = state?.document?.pages[state.currentPage - 1];
  if (!page || !state) return;
  const zoom = computeFitWidthZoom(viewer.renderRoot, page, state.rotation);
  if (zoom && zoom < state.zoom) viewer.getEngine().setZoom(zoom);
}

// A tab can restore a desktop zoom just after document-load. Fit once after
// restoration, leaving subsequent manual zoom and sidebar controls alone.
export function fitLoadedPane(viewer: VellumViewerElement): void {
  if (!narrow(viewer)) return;
  const document = viewer.viewerState?.document;
  requestAnimationFrame(() => {
    if (viewer.viewerState?.document === document) fit(viewer);
  });
}

export function observeWorkspaceWidth(host: HTMLElement): ResizeObserver | undefined {
  if (typeof ResizeObserver === "undefined") return;
  let width = 0;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry || width === entry.contentRect.width) return;
    width = entry.contentRect.width;
    for (const pane of host.shadowRoot?.querySelectorAll("vellum-viewer") ?? []) {
      fit(pane);
    }
  });
  observer.observe(host);
  return observer;
}

/** Closes the sidebar once each time a viewer with a document becomes narrow. */
export function observeViewerWidth(viewer: VellumViewerElement): ResizeObserver | undefined {
  if (typeof ResizeObserver === "undefined") return;
  let wasNarrow = narrow(viewer);
  const observer = new ResizeObserver(() => {
    const isNarrow = narrow(viewer);
    if (isNarrow && !wasNarrow && viewer.viewerState?.document) viewer.sidebarOpen = false;
    wasNarrow = isNarrow;
  });
  observer.observe(viewer);
  return observer;
}
