import type { Annotation, DocumentSource, Rotation } from "@vellum/core";
import type { VellumViewerElement } from "../vellum-viewer.js";

export interface WorkspaceTabSnapshot {
  source: DocumentSource | null;
  annotations: Annotation[];
  password?: string;
  currentPage?: number;
  zoom?: number;
  rotation?: Rotation;
}

function cloneAnnotation(annot: Annotation): Annotation {
  return JSON.parse(JSON.stringify(annot)) as Annotation;
}

async function saveTabBytesIfDirty(
  viewer: VellumViewerElement,
  fallback: DocumentSource | null,
  fallbackName: string,
): Promise<DocumentSource | null> {
  const engine = viewer.getEngine?.();
  const state = engine?.getState();
  const isDirty = engine?.isDocumentDirty ? engine.isDocumentDirty() : true;
  if (
    !state?.loaded ||
    state.document?.mimeType !== "application/pdf" ||
    !viewer.saveDocument ||
    (!isDirty && fallback)
  ) {
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = await viewer.saveDocument();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("allowBreakingSignatures")) throw err;
    // Preserve dirty signed-PDF edits/merges in the in-memory tab snapshot across tab switches (#655).
    bytes = await viewer.saveDocument({ allowBreakingSignatures: true });
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], fallbackName, { type: "application/pdf" });
}

async function cloneFallbackSource(
  fallback: DocumentSource | null,
): Promise<DocumentSource | null> {
  if (typeof File === "undefined" || !(fallback instanceof File)) return fallback;
  try {
    const buf = await fallback.arrayBuffer();
    return new File([buf], fallback.name, { type: fallback.type });
  } catch {
    return null;
  }
}

/** Captures document source, viewport state, password, and live annotations before leaving a tab. (#483, #533) */
export async function captureTabSnapshot(
  viewer: VellumViewerElement,
  fallback: DocumentSource | null,
  tabTitle: string,
): Promise<WorkspaceTabSnapshot> {
  const fallbackName =
    typeof File !== "undefined" && fallback instanceof File
      ? fallback.name
      : `${tabTitle || "document"}.pdf`;
  const engine = viewer.getEngine?.();
  const state = engine?.getState();
  const viewport = state?.loaded
    ? { currentPage: state.currentPage, zoom: state.zoom, rotation: state.rotation }
    : {};
  const password = viewer.getLastLoadedOptions?.()?.password;
  let source: DocumentSource | null = null;
  let annotations: Annotation[] = [];

  try {
    const listPromise = state?.loaded && engine?.listAnnotations ? engine.listAnnotations() : null;
    const [annots, savedFile] = await Promise.all([
      listPromise,
      saveTabBytesIfDirty(viewer, fallback, fallbackName),
    ]);
    if (annots) annotations = annots.map(cloneAnnotation);
    source = savedFile;
  } catch {
    // Non-PDF adapters may not implement saveDocument(); fall back to the loaded source.
  }

  if (!source) source = await cloneFallbackSource(fallback);
  return { source, annotations, password, ...viewport };
}

/** Restores zoom, rotation, and current page onto the viewer after switching back to a tab. (#533) */
export function restoreTabViewport(
  viewer: Pick<VellumViewerElement, "getEngine" | "goToPage">,
  saved: Pick<WorkspaceTabSnapshot, "zoom" | "rotation" | "currentPage">,
): void {
  const engine = viewer.getEngine?.();
  if (engine && saved.zoom !== undefined) engine.setZoom(saved.zoom);
  if (engine && saved.rotation) {
    const steps = ((saved.rotation % 360) + 360) % 360;
    for (let d = 0; d < steps; d += 90) engine.rotateClockwise();
  }
  if (saved.currentPage !== undefined && saved.currentPage > 1) {
    viewer.goToPage?.(saved.currentPage);
  }
}

function secondaryState(viewer: VellumViewerElement) {
  return viewer.getEngine?.()?.getState?.();
}

/** The same pane can receive a new file while a snapshot or annotations are pending. */
function secondaryDocumentGuard(
  viewer: VellumViewerElement,
  isCurrent: () => boolean,
  source = viewer.getLastLoadedSource?.(),
): () => boolean {
  const document = secondaryState(viewer)?.document;
  return () => {
    if (!isCurrent()) return false;
    const state = secondaryState(viewer);
    return (
      !state?.loading &&
      state?.document === document &&
      (!viewer.getLastLoadedSource || viewer.getLastLoadedSource() === source)
    );
  };
}

async function loadSnapshotIntoSecondary(
  secViewer: VellumViewerElement,
  saved: WorkspaceTabSnapshot,
  isCurrent: () => boolean,
): Promise<void> {
  if (!saved.source) return;
  const opts = saved.password !== undefined ? { password: saved.password } : undefined;
  await secViewer.loadDocument(saved.source, opts);
  if (!isCurrent()) return;
  // A failed load can resolve while the previous document remains visible.
  const state = secondaryState(secViewer);
  if (state?.loaded === false || state?.error || state?.errorCode) return;
  const canRestore = secondaryDocumentGuard(secViewer, isCurrent, saved.source);
  if (!canRestore()) return;
  restoreTabViewport(secViewer, saved);
  await restoreTabAnnotations(secViewer, saved.annotations, canRestore);
}

/**
 * Loads a tab's File/edited snapshot (or active primary document) into the secondary
 * split-view pane so File-opened documents display side-by-side (#602).
 */
export async function syncSecondaryPaneViewer(
  secViewer: VellumViewerElement | null,
  primaryViewer: VellumViewerElement | null,
  secTab: { id: string; title: string; src: string } | undefined,
  activeTabId: string,
  tabSources: Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>,
  isCurrent: () => boolean = () => true,
  onMirror?: (source: DocumentSource) => void,
): Promise<void> {
  if (!secViewer || !secTab || !isCurrent() || secondaryState(secViewer)?.loading) return;
  const canLoad = secondaryDocumentGuard(secViewer, isCurrent);
  if (secTab.id === activeTabId && primaryViewer) {
    const fallback = primaryViewer.getLastLoadedSource?.() ?? (secTab.src || null);
    if (!fallback) {
      secViewer.clearDocument?.();
      return;
    }
    const snap = await captureTabSnapshot(primaryViewer, fallback, secTab.title);
    if (canLoad() && snap.source) {
      onMirror?.(snap.source);
      await loadSnapshotIntoSecondary(secViewer, snap, isCurrent);
    }
    return;
  }
  const saved = await tabSources.get(secTab.id);
  if (!canLoad()) return;
  if (saved?.source) await loadSnapshotIntoSecondary(secViewer, saved, isCurrent);
  else if (secTab.src) await secViewer.loadDocument(secTab.src);
  else secViewer.clearDocument?.();
}

/** Restores captured annotations into the viewer and syncs UI controller state (#483, #1019). */
export async function restoreTabAnnotations(
  viewer: VellumViewerElement,
  annotations: readonly Annotation[],
  isStillActive: () => boolean,
): Promise<void> {
  if (annotations.length === 0 || !isStillActive()) return;
  const engine = viewer.getEngine?.();
  if (!engine) return;
  try {
    const existing = await engine.listAnnotations();
    if (!isStillActive()) return;
    const existingIds = new Set(existing.map((a) => a.id));
    for (const annot of annotations) {
      if (!isStillActive()) return;
      if (existingIds.has(annot.id)) continue;
      await engine.addAnnotation(cloneAnnotation(annot));
    }
    if (isStillActive()) await viewer.syncAnnotations?.();
  } catch {
    // Ignore restore errors on non-annotatable adapters.
  }
}
