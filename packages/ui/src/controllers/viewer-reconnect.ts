import { type Annotation, getMessages, type ViewerState } from "@vellum/core";
import type { ViewerMountHost, ViewerMountRuntime } from "./viewer-connect.js";
import { inheritRecoveryFlag, restoreTabViewport } from "./workspace-tab-snapshot.js";

export interface ReconnectSnapshot extends Pick<ViewerState, "currentPage" | "zoom" | "rotation"> {
  src: string;
  file?: File;
  annotations?: Annotation[];
  editsLost?: boolean;
}

/** Preserve edits only in memory. Never relax the normal signature or encryption checks. */
export async function captureReconnect(
  host: ViewerMountHost,
  rt: ViewerMountRuntime,
  src: string,
): Promise<ReconnectSnapshot> {
  const engine = host.getEngine();
  const { currentPage, zoom, rotation, document } = engine.getState();
  const saved: ReconnectSnapshot = { src, currentPage, zoom, rotation };
  const source = rt.lastLoaded?.source;
  try {
    const dirty = engine.isDocumentDirty();
    const save = async () => {
      if (!dirty && source) return;
      if (document?.mimeType !== "application/pdf") {
        saved.editsLost = dirty;
        return;
      }
      const bytes = await engine.saveDocument();
      const name = source instanceof File ? source.name : "document.pdf";
      saved.file = inheritRecoveryFlag(
        new File([new Uint8Array(bytes)], name, { type: "application/pdf" }),
        source,
      );
    };
    const captureAnnotations = async () => {
      if ((await engine.getHistoryState()).canUndo)
        saved.annotations = await engine.listAnnotations();
    };
    const results = await Promise.allSettled([save(), captureAnnotations()]);
    if (results.some((r) => r.status === "rejected")) saved.editsLost = true;
  } catch {
    saved.editsLost = true;
  }
  return saved;
}

function reportLostEdits(host: ViewerMountHost): void {
  host.dispatchEvent(
    new CustomEvent("viewer-error", {
      bubbles: true,
      composed: true,
      detail: {
        code: "PAGE_OPERATION_FAILED",
        message: getMessages(host.locale).ui.reconnectEditsLost,
      },
    }),
  );
}

async function restoreAnnotations(
  host: ViewerMountHost,
  annotations: Annotation[],
  active: () => boolean,
): Promise<void> {
  const engine = host.getEngine();
  const existing = await engine.listAnnotations();
  if (!active()) return;
  if (existing.length) await engine.clearAnnotations();
  for (const annotation of annotations) {
    if (!active()) return;
    await engine.addAnnotation(annotation);
  }
  if (active()) await host.syncAnnotations();
}

export async function restoreReconnect(
  host: ViewerMountHost,
  rt: ViewerMountRuntime,
  saved: ReconnectSnapshot,
): Promise<void> {
  const engine = host.getEngine();
  const original = rt.lastLoaded;
  const source = saved.file ?? original?.source;
  let epoch: number | undefined;
  const current = () =>
    host.isConnected &&
    host.getEngine() === engine &&
    host.src === saved.src &&
    rt.reconnect === saved &&
    rt.getLoadEpoch?.() === epoch;
  const hasEdits = Boolean(saved.editsLost || saved.file || saved.annotations);
  if (!source) {
    if (hasEdits) reportLostEdits(host);
    return;
  }
  let lost = saved.editsLost;
  try {
    const nonString = rt.hasNonStringRequest;
    const load = host.loadDocument(source, original?.options);
    epoch = rt.getLoadEpoch?.();
    rt.restoringEpoch = epoch;
    // A URL-backed document remains controlled by src even when the snapshot is a File.
    rt.hasNonStringRequest = nonString;
    await load;
    if (!current() || engine.getState().loading) return;
    if (!engine.getState().loaded) {
      if (hasEdits) reportLostEdits(host);
      return;
    }
    if (rt.lastLoaded?.source !== source) return;
    const restored = engine.getState().document;
    const active = () =>
      current() && !engine.getState().loading && engine.getState().document === restored;
    restoreTabViewport(host, saved);
    if (saved.annotations && !lost) await restoreAnnotations(host, saved.annotations, active);
  } catch {
    lost = true;
  }
  if (lost && current()) reportLostEdits(host);
}

export function scheduleViewerDisconnectDispose(opts: {
  isConnected: () => boolean;
  hasDocument: () => boolean;
  beforeDispose?: () => Promise<void>;
  onDispose: () => void;
  onDocumentClosed: () => void;
  markPending: (v: boolean) => void;
  markDisposedWithDoc: (v: boolean) => void;
}): void {
  opts.markPending(true);
  queueMicrotask(async () => {
    if (opts.isConnected()) return;
    const hadDoc = opts.hasDocument();
    if (hadDoc && opts.beforeDispose) {
      await opts.beforeDispose();
      if (opts.isConnected()) return;
    }
    opts.markPending(false);
    opts.onDispose();
    if (hadDoc) {
      opts.markDisposedWithDoc(true);
      opts.onDocumentClosed();
    }
  });
}
