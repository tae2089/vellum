import type {
  DocumentSource,
  LoadDocumentOptions,
  VellumEngine,
  VellumLocale,
  ViewerState,
} from "@vellum-sdk/core";
import { stopFollowingWindow } from "../components/viewer-more-menu.js";
import { bindViewerHostListeners, unbindViewerHostListeners } from "./viewer-lifecycle.js";
import {
  captureReconnect,
  type ReconnectSnapshot,
  restoreReconnect,
  scheduleViewerDisconnectDispose,
} from "./viewer-reconnect.js";
import { attachViewerRecovery, detachViewerRecovery } from "./viewer-recovery.js";
import type { ViewportInterruption } from "./viewport-interruption.js";

export interface ViewerMountHost extends HTMLElement {
  src: string;
  clearDocument(): void;
  locale: VellumLocale;
  goToPage(page: number): void;
  syncAnnotations(): Promise<void>;
  maxCachedPages: number;
  viewerState: ViewerState;
  getEngine(): VellumEngine;
  loadDocument(source: DocumentSource, options?: LoadDocumentOptions): Promise<void>;
}

/**
 * Hands the viewer's language to the renderer, for text drawn into pages such as chart
 * notices, and paints an open document again when the language changes (#3386).
 */
export function syncViewerLocale(
  host: { locale: VellumLocale; viewerState?: ViewerState },
  changed: ReadonlyMap<string, unknown>,
  renderer: object,
  rerender: () => void,
): void {
  if (!changed.has("locale")) return;
  (renderer as { locale?: VellumLocale }).locale = host.locale;
  if (changed.get("locale") !== undefined && host.viewerState?.document) rerender();
}

/** Refresh SDK and workspace transforms once, leaving anchored zoom and fit to their handlers. */
export function subscribeViewerState(
  host: Pick<ViewerMountHost, "getEngine" | "viewerState" | "isConnected"> & {
    warningsDismissed?: boolean;
  },
  renderer: { readonly cacheRevision: number; readonly interruption?: ViewportInterruption },
  refresh: () => void,
): () => void {
  let request = 0;
  // The engine appends warnings to the live DocumentInfo. Keep the array
  // reference separately so a later operation can surface its own warning.
  let warnings = host.viewerState?.document?.warnings;
  const unsubscribe = host.getEngine().subscribe((next) => {
    const latest = next.document?.warnings;
    if (latest && latest !== warnings && latest.length >= (warnings?.length ?? 0)) {
      host.warningsDismissed = false;
    }
    warnings = latest;
    const previous = host.viewerState;
    host.viewerState = next;
    if (next.document && !next.loading && next.errorCode) {
      renderer.interruption?.reportState(host.getEngine(), next.errorCode);
    }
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
  disconnectEpoch?: number;
  restoringEpoch?: number;
  detachedSrc?: string;
  getLoadEpoch?(): number;
  reconnect?: ReconnectSnapshot;
  initialSrcLoadedInConnect: string | null;
  hasNonStringRequest?: boolean;
  lastLoaded: { source: DocumentSource; options?: LoadDocumentOptions; boundSrc?: string } | null;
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
    loadEpoch: number;
    resetCaches(): void;
    initEngine(): void;
    setupObserver(f: boolean): void;
    onActivateHost: () => void;
    onWindowKeyDown: (e: KeyboardEvent) => void;
    memoryBudgetBytes?: number;
    renderer: { setLimit(l: number, budget?: number): void; disconnect(): void };
    scrollSync: { detach(): void };
    touchGestures: { detach(): void };
    annotations: { draft: unknown };
    requestUpdate(): void;
    unsubscribe: (() => void) | null;
    engine?: VellumEngine;
  },
): ViewerMountRuntime {
  const rt: ViewerMountRuntime = {
    pendingDisconnectDispose: false,
    disposedWithDoc: false,
    initialSrcLoadedInConnect: null,
    lastLoaded: null,
    getLoadEpoch: () => el.loadEpoch,
    setLimit: (l) => el.renderer.setLimit(l, el.memoryBudgetBytes),
    initEngine: () => el.initEngine(),
    setupObserver: (f) => el.setupObserver(f),
    detachAll: () => {
      // A detached capture target may never receive the release event.
      if (el.annotations.draft) {
        el.annotations.draft = null;
        el.requestUpdate();
      }
      el.scrollSync.detach();
      el.touchGestures.detach();
      el.renderer.disconnect();
    },
    disposeRuntime: () => {
      el.loadEpoch += 1;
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

function openConnectedSource(host: ViewerMountHost, rt: ViewerMountRuntime): void {
  if (host.src) {
    rt.initialSrcLoadedInConnect = host.src;
    void host.loadDocument(host.src);
  } else if (rt.detachedSrc && !rt.hasNonStringRequest) {
    host.clearDocument();
  }
}

export function handleViewerConnected(host: ViewerMountHost, rt: ViewerMountRuntime): void {
  bindViewerHostListeners(host, rt.onActivate, rt.onKeyDown);
  attachViewerRecovery(host, rt);
  if (rt.pendingDisconnectDispose) {
    rt.pendingDisconnectDispose = false;
    if (host.src !== rt.detachedSrc) openConnectedSource(host, rt);
    rt.setupObserver(true);
    return;
  }
  rt.setLimit(host.maxCachedPages);
  rt.initEngine();
  const saved = rt.reconnect;
  const reopen = rt.disposedWithDoc;
  rt.disposedWithDoc = false;
  if (saved && (host.src === saved.src || (!host.src && rt.hasNonStringRequest))) {
    saved.src = host.src;
    rt.initialSrcLoadedInConnect = host.src || null;
    const engine = host.getEngine();
    // Keep the snapshot available if the host disconnects again during the load.
    void restoreReconnect(host, rt, saved).finally(() => {
      if (host.isConnected && host.getEngine() === engine && rt.reconnect === saved) {
        rt.reconnect = undefined;
      }
    });
    return;
  }
  rt.reconnect = undefined;
  if (reopen && !saved && !host.src && rt.lastLoaded) {
    void host.loadDocument(rt.lastLoaded.source, rt.lastLoaded.options);
  } else {
    openConnectedSource(host, rt);
  }
}

export function handleViewerDisconnected(host: ViewerMountHost, rt: ViewerMountRuntime): void {
  unbindViewerHostListeners(host, rt.onActivate, rt.onKeyDown);
  detachViewerRecovery(host);
  rt.detachAll();
  stopFollowingWindow(host.shadowRoot);
  const src = rt.lastLoaded?.boundSrc ?? host.src;
  rt.detachedSrc = src;
  const epoch = (rt.disconnectEpoch ?? 0) + 1;
  rt.disconnectEpoch = epoch;
  const cancelled = () => host.isConnected || rt.disconnectEpoch !== epoch;
  scheduleViewerDisconnectDispose({
    isConnected: cancelled,
    beforeDispose: async () => {
      // A document-load listener may detach us before the viewport or annotations return.
      if (rt.reconnect && rt.getLoadEpoch?.() === rt.restoringEpoch) return;
      const snapshot = await captureReconnect(host, rt, src);
      if (!cancelled() && host.viewerState.document) rt.reconnect = snapshot;
    },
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
