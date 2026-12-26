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

function paneState(viewer: VellumViewerElement) {
  return viewer.getEngine?.()?.getState?.();
}

/** The same pane can receive a new file while a snapshot or annotations are pending. */
function paneDocumentGuard(
  viewer: VellumViewerElement,
  isCurrent: () => boolean,
  source = viewer.getLastLoadedSource?.(),
): () => boolean {
  const document = paneState(viewer)?.document;
  return () => {
    if (!isCurrent()) return false;
    const state = paneState(viewer);
    return (
      !state?.loading &&
      state?.document === document &&
      (!viewer.getLastLoadedSource || viewer.getLastLoadedSource() === source)
    );
  };
}

/** Restore a saved tab, or mirror a primary viewer known to own this tab. */
export async function restorePaneDocument(
  viewer: VellumViewerElement | null,
  primary: VellumViewerElement | null,
  tab: { id: string; title: string; src: string } | undefined,
  activeId: string,
  tabSources: Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>,
  isCurrent: () => boolean = () => true,
  onStart?: (source: DocumentSource, mirrored: boolean) => void,
): Promise<boolean> {
  if (!viewer || !tab || !isCurrent() || paneState(viewer)?.loading) return false;
  const canLoad = paneDocumentGuard(viewer, isCurrent);
  const mirrored = tab.id === activeId && primary !== null;
  let saved: WorkspaceTabSnapshot | undefined;
  if (mirrored) {
    const fallback = primary.getLastLoadedSource?.() ?? (tab.src || null);
    if (fallback) saved = await captureTabSnapshot(primary, fallback, tab.title);
  } else {
    saved = await tabSources.get(tab.id);
  }
  if (!canLoad()) return false;
  const source = saved?.source ?? tab.src;
  if (!source) {
    if (paneState(viewer)?.loaded) viewer.clearDocument?.();
    return false;
  }
  onStart?.(source, mirrored);
  return loadPaneSource(viewer, source, saved, isCurrent);
}

async function loadPaneSource(
  viewer: VellumViewerElement,
  source: DocumentSource,
  saved: WorkspaceTabSnapshot | undefined,
  isCurrent: () => boolean,
): Promise<boolean> {
  if (saved?.source) {
    const opts = saved.password !== undefined ? { password: saved.password } : undefined;
    await viewer.loadDocument(source, opts);
  } else {
    await viewer.loadDocument(source);
  }
  if (!isCurrent()) return false;
  // Failed loads can resolve while the previous document remains visible.
  const state = paneState(viewer);
  if (state?.loaded === false || state?.error || state?.errorCode) return false;
  const canRestore = paneDocumentGuard(viewer, isCurrent, source);
  if (!canRestore()) return false;
  if (!saved?.source) return true;
  restoreTabViewport(viewer, saved);
  return restoreTabAnnotations(viewer, saved.annotations, canRestore);
}

/** Restores captured annotations into the viewer and syncs UI controller state (#483, #1019). */
export async function restoreTabAnnotations(
  viewer: VellumViewerElement,
  annotations: readonly Annotation[],
  isStillActive: () => boolean,
): Promise<boolean> {
  if (!isStillActive()) return false;
  if (annotations.length === 0) return true;
  const engine = viewer.getEngine?.();
  if (!engine) return false;
  try {
    const existing = await engine.listAnnotations();
    if (!isStillActive()) return false;
    const existingIds = new Set(existing.map((a) => a.id));
    for (const annot of annotations) {
      if (!isStillActive()) return false;
      if (existingIds.has(annot.id)) continue;
      await engine.addAnnotation(cloneAnnotation(annot));
    }
    if (isStillActive()) await viewer.syncAnnotations?.();
    return isStillActive();
  } catch {
    return false;
  }
}
