import type { DocumentSource, LoadDocumentOptions, VellumEngine, ViewerState } from "@vellum/core";
import {
  bindViewerHostListeners,
  scheduleViewerDisconnectDispose,
  unbindViewerHostListeners,
} from "./viewer-lifecycle.js";

export interface ViewerMountHost extends HTMLElement {
  src: string;
  maxCachedPages: number;
  viewerState: ViewerState;
  getEngine(): VellumEngine;
  loadDocument(source: DocumentSource, options?: LoadDocumentOptions): Promise<void>;
}

/** Refresh SDK and workspace transforms once, leaving anchored zoom and fit to their handlers. */
export function subscribeViewerState(
  host: Pick<ViewerMountHost, "getEngine" | "viewerState" | "isConnected">,
  renderer: { readonly cacheRevision: number },
  refresh: () => void,
): () => void {
  let request = 0;
  const unsubscribe = host.getEngine().subscribe((next) => {
    const previous = host.viewerState;
    host.viewerState = next;
    if (!next.document || previous?.document !== next.document) {
      request++;
      return;
    }
    if (previous.zoom === next.zoom && previous.rotation === next.rotation) return;
    const current = ++request;
    const revision = renderer.cacheRevision;
    queueMicrotask(() => {
      // Toolbar and gesture handlers invalidate the cache synchronously after setting zoom.
      if (current === request && host.isConnected && revision === renderer.cacheRevision) {
        refresh();
      }
    });
  });
  return () => {
    request++;
    unsubscribe();
  };
}

export interface ViewerMountRuntime {
  pendingDisconnectDispose: boolean;
  disposedWithDoc: boolean;
  initialSrcLoadedInConnect: string | null;
  hasNonStringRequest?: boolean;
  lastLoaded: { source: DocumentSource; options?: LoadDocumentOptions } | null;
  setLimit(limit: number): void;
  initEngine(): void;
  setupObserver(force: boolean): void;
  detachAll(): void;
  disposeRuntime(): void;
  emitClosed(): void;
  onActivate: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

export function createViewerMountRuntime(
  opts: Omit<
    ViewerMountRuntime,
    "pendingDisconnectDispose" | "disposedWithDoc" | "initialSrcLoadedInConnect" | "lastLoaded"
  >,
): ViewerMountRuntime {
  return {
    pendingDisconnectDispose: false,
    disposedWithDoc: false,
    initialSrcLoadedInConnect: null,
    lastLoaded: null,
    ...opts,
  };
}

export function bindViewerElementMount(
  el: EventTarget & {
    resetCaches(): void;
    initEngine(): void;
    setupObserver(f: boolean): void;
    onActivateHost: () => void;
    onWindowKeyDown: (e: KeyboardEvent) => void;
    renderer: { setLimit(l: number): void; disconnect(): void };
    scrollSync: { detach(): void };
    touchGestures: { detach(): void };
    unsubscribe: (() => void) | null;
    engine?: VellumEngine;
  },
): ViewerMountRuntime {
  const rt: ViewerMountRuntime = {
    pendingDisconnectDispose: false,
    disposedWithDoc: false,
    initialSrcLoadedInConnect: null,
    lastLoaded: null,
    setLimit: (l) => el.renderer.setLimit(l),
    initEngine: () => el.initEngine(),
    setupObserver: (f) => el.setupObserver(f),
    detachAll: () => {
      el.scrollSync.detach();
      el.touchGestures.detach();
      el.renderer.disconnect();
    },
    disposeRuntime: () => {
      el.resetCaches();
      rt.initialSrcLoadedInConnect = null;
      el.unsubscribe?.();
      el.engine?.dispose();
    },
    emitClosed: () =>
      el.dispatchEvent(
        new CustomEvent("document-close", {
          detail: { reason: "disconnected" },
          bubbles: true,
          composed: true,
        }),
      ),
    onActivate: el.onActivateHost,
    onKeyDown: el.onWindowKeyDown,
  };
  return rt;
}

export function handleViewerConnected(host: ViewerMountHost, rt: ViewerMountRuntime): void {
  if (rt.pendingDisconnectDispose) {
    rt.pendingDisconnectDispose = false;
    bindViewerHostListeners(host, rt.onActivate, rt.onKeyDown);
    rt.setupObserver(true);
    return;
  }
  rt.setLimit(host.maxCachedPages);
  rt.initEngine();
  bindViewerHostListeners(host, rt.onActivate, rt.onKeyDown);
  if (host.src) {
    rt.initialSrcLoadedInConnect = host.src;
    void host.loadDocument(host.src);
  } else if (rt.disposedWithDoc && rt.lastLoaded) {
    rt.disposedWithDoc = false;
    void host.loadDocument(rt.lastLoaded.source, rt.lastLoaded.options);
  }
}

export function handleViewerDisconnected(host: ViewerMountHost, rt: ViewerMountRuntime): void {
  unbindViewerHostListeners(host, rt.onActivate, rt.onKeyDown);
  rt.detachAll();
  scheduleViewerDisconnectDispose({
    isConnected: () => host.isConnected,
    hasDocument: () => Boolean(host.viewerState?.document),
    onDispose: () => rt.disposeRuntime(),
    onDocumentClosed: () => rt.emitClosed(),
    markPending: (v) => {
      rt.pendingDisconnectDispose = v;
    },
    markDisposedWithDoc: (v) => {
      rt.disposedWithDoc = v;
    },
  });
}
