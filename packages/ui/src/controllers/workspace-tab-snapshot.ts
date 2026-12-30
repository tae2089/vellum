import { type Annotation, type DocumentSource, type Rotation, VellumError } from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { type DownloadState, downloadState, restoreDownloadState } from "./document-io.js";
import { isAllowBreakingSignaturesError } from "./load-failure.js";
import { captureView, restoreView } from "./workspace-view.js";

export type WorkspaceProblem = "save" | "capture-annotations" | "restore-annotations" | "source";
type ReportProblem = (reason: WorkspaceProblem) => void;

export interface WorkspaceTabSnapshot {
  source: DocumentSource | null;
  annotations: Annotation[];
  /** Includes edits retained in an earlier in-memory copy of this tab. */
  modified?: boolean;
  download?: DownloadState;
  /** The original source and edited page indices may disagree. Never display a failed capture. */
  incomplete?: boolean;
  /** Original encryption info removed during redaction so restored tabs still prompt on save (#3977). */
  removedRedactionSecurity?: import("@vellum-sdk/core").RedactionRemovedSecurityInfo | null;
  password?: string;
  view?: ReturnType<typeof captureView>;
  currentPage?: number;
  zoom?: number;
  rotation?: Rotation;
}

// While the worker saves, reset must be able to check a tab without awaiting its bytes.
// Replace the live probe with a boolean when the capture settles so no viewer is retained.
const changes = new WeakMap<Promise<WorkspaceTabSnapshot>, boolean | (() => boolean)>();

export function isModifiedSnapshot(
  value: WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>,
): boolean {
  if (!(value instanceof Promise)) return value.modified === true;
  const check = changes.get(value);
  return typeof check === "function" ? check() : check === true;
}

// Signed PDF recovery copies (#655) are only for restoring a tab. They are not
// host exports, even after a later tab switch or viewer reconnect.
const recoveryFiles = new WeakSet<File>();

export function recoveryOnly(source: DocumentSource | null | undefined): boolean {
  return typeof File !== "undefined" && source instanceof File && recoveryFiles.has(source);
}

export function inheritRecoveryFlag(file: File, source: DocumentSource | null | undefined): File {
  if (recoveryOnly(source)) recoveryFiles.add(file);
  return file;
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
  let internal = false;
  let bytes: Uint8Array;
  try {
    bytes = await viewer.saveDocument({ workspaceBaseline: true });
  } catch (err) {
    if (!isAllowBreakingSignaturesError(err)) throw err;
    // Preserve dirty signed-PDF edits/merges in the in-memory tab snapshot across tab switches (#655).
    bytes = await viewer.saveDocument({ allowBreakingSignatures: true });
    internal = true;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy], fallbackName, { type: "application/pdf" });
  if (internal || engine?.getRemovedRedactionSecurity?.()) recoveryFiles.add(file);
  return inheritRecoveryFlag(file, fallback);
}

async function cloneFallbackSource(
  fallback: DocumentSource | null,
): Promise<DocumentSource | null> {
  if (typeof File === "undefined" || !(fallback instanceof File)) return fallback;
  try {
    const buf = await fallback.arrayBuffer();
    return inheritRecoveryFlag(new File([buf], fallback.name, { type: fallback.type }), fallback);
  } catch {
    return null;
  }
}

/** Captures document source, viewport state, password, and live annotations before leaving a tab. (#483, #533) */
export async function captureTabSnapshot(
  viewer: VellumViewerElement,
  fallback: DocumentSource | null,
  tabTitle: string,
  report?: ReportProblem,
): Promise<WorkspaceTabSnapshot> {
  const fallbackName =
    typeof File !== "undefined" && fallback instanceof File
      ? fallback.name
      : `${tabTitle || "document"}.pdf`;
  const engine = viewer.getEngine?.();
  const state = engine?.getState();
  const viewport = state?.loaded
    ? {
        view: captureView(viewer),
        currentPage: state.currentPage,
        zoom: state.zoom,
        rotation: state.rotation,
      }
    : {};
  const password = viewer.getLastLoadedOptions?.()?.password;
  const readAnnotations = async () =>
    state?.loaded && engine?.listAnnotations
      ? (await engine.listAnnotations("workspace")).map(cloneAnnotation)
      : [];
  // A failed save must not discard annotations, or vice versa.
  const [list, file] = await Promise.allSettled([
    readAnnotations(),
    saveTabBytesIfDirty(viewer, fallback, fallbackName),
  ]);
  if (file.status === "rejected") report?.("save");
  if (list.status === "rejected") report?.("capture-annotations");
  const annotations = list.status === "fulfilled" ? list.value : [];
  const saved = file.status === "fulfilled" ? file.value : null;
  const source = saved ?? (await cloneFallbackSource(fallback));
  if (!source && state?.loaded) report?.("source");
  const incomplete = !source || file.status === "rejected" || list.status === "rejected";
  const removedRedactionSecurity = engine?.getRemovedRedactionSecurity?.() ?? null;
  return {
    source,
    annotations,
    password,
    ...viewport,
    ...(removedRedactionSecurity ? { removedRedactionSecurity } : {}),
    ...(incomplete && { incomplete }),
  };
}

export function captureStableSnapshot(
  viewer: VellumViewerElement,
  fallback: DocumentSource | null,
  title: string,
  report?: ReportProblem,
  modified = false,
): Promise<WorkspaceTabSnapshot> {
  const engine = viewer.getEngine();
  const request = viewer.getLoadEpoch?.();
  const initial = engine.getEditRevision?.();
  const current = () => viewer.getLoadEpoch?.() === request && viewer.getEngine() === engine;
  const changed = () => modified || (current() && initial !== engine.getEditRevision?.());
  const result: Promise<WorkspaceTabSnapshot> = readStableSnapshot(
    viewer,
    fallback,
    title,
    current,
    report,
  ).then((snapshot) => {
    if (changed()) snapshot.modified = true;
    if (current() && typeof engine.getOpeningRevision === "function")
      snapshot.download = downloadState(engine);
    changes.set(result, !!snapshot.modified);
    return snapshot;
  });
  changes.set(result, () => changed() || (current() && !!engine.getPendingEdits?.()));
  return result;
}

/** A split can be closed while a worker edit or another input is still in flight. */
async function readStableSnapshot(
  viewer: VellumViewerElement,
  fallback: DocumentSource | null,
  title: string,
  current: () => boolean,
  report?: ReportProblem,
): Promise<WorkspaceTabSnapshot> {
  const engine = viewer.getEngine();
  for (let attempt = 0; attempt < 2; attempt++) {
    const pending = engine.getPendingEdits?.();
    if (pending) {
      await pending;
      if (!current()) return { source: null, annotations: [], incomplete: true };
    }
    const before = engine.getEditRevision?.();
    const snapshot = await captureTabSnapshot(viewer, fallback, title, report);
    if (snapshot.incomplete || !current()) return snapshot;
    if (before === engine.getEditRevision?.() && !engine.getPendingEdits?.()) return snapshot;
  }
  // Preserve the live viewer if edits continue during the retry.
  report?.("save");
  return { source: null, annotations: [], incomplete: true };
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
  onStart?: (source: DocumentSource, mirrored: boolean, modified: boolean) => void,
  report?: ReportProblem,
): Promise<boolean> {
  if (!viewer || !tab || !isCurrent() || paneState(viewer)?.loading) return false;
  const canLoad = paneDocumentGuard(viewer, isCurrent);
  const mirrored = tab.id === activeId && primary !== null;
  let saved: WorkspaceTabSnapshot | undefined;
  if (mirrored) {
    const fallback = primary.getLastLoadedSource?.() ?? (tab.src || null);
    if (fallback) saved = await captureStableSnapshot(primary, fallback, tab.title, report);
  } else {
    saved = await tabSources.get(tab.id);
  }
  if (!canLoad() || saved?.incomplete) return false;
  const source = saved?.source ?? tab.src;
  if (!source) {
    if (paneState(viewer)?.loaded) viewer.clearDocument?.();
    return false;
  }
  onStart?.(source, mirrored, !mirrored && !!saved?.modified);
  return loadPaneSource(viewer, source, saved, isCurrent, report, mirrored);
}

async function loadPaneSource(
  viewer: VellumViewerElement,
  source: DocumentSource,
  saved: WorkspaceTabSnapshot | undefined,
  isCurrent: () => boolean,
  report: ReportProblem | undefined,
  mirrored: boolean,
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
  if (!mirrored) restoreView(viewer, saved.view);
  restoreTabViewport(viewer, saved);
  if (saved.removedRedactionSecurity) {
    await viewer.getEngine().restoreRemovedRedactionSecurity?.(saved.removedRedactionSecurity);
  }
  // A snapshot without a captured edit state (e.g. a source-only tab)
  // cannot authoritatively delete annotations from the loaded document.
  if (!saved.annotations.length && saved.download === undefined) return true;
  const restored = await restoreTabAnnotations(viewer, saved.annotations, canRestore, report);
  if (restored && canRestore() && saved.download !== undefined) {
    restoreDownloadState(viewer.getEngine(), saved.download);
  }
  return restored;
}

// The captured list represents the whole tab, including deletions. Removing
// a parent can cascade, so read back the actual survivors before upserting.
async function retainedAnnotations(
  engine: ReturnType<VellumViewerElement["getEngine"]>,
  annotations: readonly Annotation[],
  active: () => boolean,
) {
  const wanted = new Set(annotations.map((a) => a.id));
  const loaded = await engine.listAnnotations();
  const stale = loaded.filter((a) => !wanted.has(a.id));
  if (!stale.length) return loaded;
  for (const item of stale) {
    if (!active()) return [];
    await engine.removeAnnotation(item.id);
  }
  const survivors = await engine.listAnnotations();
  if (survivors.some((a) => !wanted.has(a.id)))
    throw new VellumError("ANNOTATION_FAILED", "Incomplete workspace annotation removal");
  return survivors;
}

// PDFium may round a normalized rectangle by one unit at four decimal
// places on a form save. Replaying that drift creates a spurious Undo step.
function sameAnnotation(a: Annotation, b: Annotation) {
  const near = (x: number, y: number) => Math.abs(x - y) <= 0.0001 + Number.EPSILON;
  return (
    near(a.rect.x, b.rect.x) &&
    near(a.rect.y, b.rect.y) &&
    near(a.rect.width, b.rect.width) &&
    near(a.rect.height, b.rect.height) &&
    JSON.stringify({ ...a, rect: b.rect }) === JSON.stringify(b)
  );
}

/** Restores captured annotations into the viewer and syncs UI controller state (#483, #1019). */
export async function restoreTabAnnotations(
  viewer: VellumViewerElement,
  annotations: readonly Annotation[],
  isStillActive: () => boolean,
  report?: ReportProblem,
): Promise<boolean> {
  if (!isStillActive()) return false;

  const engine = viewer.getEngine();
  let complete = true;
  try {
    const existing = await retainedAnnotations(engine, annotations, isStillActive);
    const byId = new Map(existing.map((a) => [a.id, a]));
    for (const annot of annotations) {
      if (!isStillActive()) return false;
      const previous = byId.get(annot.id);
      try {
        if (!previous) await engine.addAnnotation(cloneAnnotation(annot));
        else if (!sameAnnotation(previous, annot)) {
          if (!(await engine.updateAnnotation(cloneAnnotation(annot)))) complete = false;
        }
      } catch {
        complete = false;
      }
    }
    if (isStillActive()) await viewer.syncAnnotations?.();
  } catch {
    complete = false;
  }
  if (!isStillActive()) return false;
  if (!complete) report?.("restore-annotations");
  return complete;
}
