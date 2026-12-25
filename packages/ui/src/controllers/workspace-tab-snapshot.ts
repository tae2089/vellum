import type { Annotation, DocumentSource } from "@vellum/core";
import type { VellumViewerElement } from "../vellum-viewer.js";

export interface WorkspaceTabSnapshot {
  source: DocumentSource | null;
  annotations: Annotation[];
}

function cloneAnnotation(annot: Annotation): Annotation {
  return JSON.parse(JSON.stringify(annot)) as Annotation;
}

/** Captures both the document source and live annotations before leaving a tab. (#483) */
export async function captureTabSnapshot(
  viewer: VellumViewerElement,
  fallback: DocumentSource | null,
  tabTitle: string,
): Promise<WorkspaceTabSnapshot> {
  const fallbackName =
    typeof File !== "undefined" && fallback instanceof File
      ? fallback.name
      : `${tabTitle || "document"}.pdf`;
  let source: DocumentSource | null = null;
  let annotations: Annotation[] = [];

  try {
    const engine = viewer.getEngine?.();
    const state = engine?.getState();
    const listPromise = state?.loaded && engine?.listAnnotations ? engine.listAnnotations() : null;
    // Only snapshot PDF edits via saveDocument(); non-PDF adapters export PDF bytes (#460).
    const savePromise =
      state?.loaded && state.document?.mimeType === "application/pdf" && viewer.saveDocument
        ? viewer.saveDocument()
        : null;
    const [annots, bytes] = await Promise.all([listPromise, savePromise]);
    if (annots) annotations = annots.map(cloneAnnotation);
    if (bytes) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      source = new File([copy], fallbackName, { type: "application/pdf" });
    }
  } catch {
    // Non-PDF adapters may not implement saveDocument(); fall back to the loaded source.
  }

  if (!source) {
    if (typeof File !== "undefined" && fallback instanceof File) {
      try {
        const buf = await fallback.arrayBuffer();
        source = new File([buf], fallback.name, { type: fallback.type });
      } catch {
        source = null;
      }
    } else {
      source = fallback;
    }
  }
  return { source, annotations };
}

/** Restores captured annotations into the viewer after loading the tab's document. (#483) */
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
  } catch {
    // Ignore restore errors on non-annotatable adapters.
  }
}
