import type { Annotation } from "../annotation-types.js";
import { listStoreAnnotations } from "./annotation-store-bridge.js";
import type { ImportedPdfAnnotationTracker } from "./pdfium-annot-import.js";
import { setAnnotString } from "./pdfium-annot-metadata.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

/** Lines and polygons have entries the store does not know, such as `/IC`, `/LL` and dashes. */
const keepsOriginal = (mark: Annotation) =>
  mark.kind.type === "arrow" || mark.kind.type === "polygon";

/** Ids of imported shapes that are still as they were remembered. */
export function uneditedShapes(
  marks: Iterable<Annotation>,
  tracker: ImportedPdfAnnotationTracker,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const mark of marks) {
    const original = tracker.entries.get(mark.id)?.original;
    if (original && original === JSON.stringify(mark)) ids.add(mark.id);
  }
  return ids;
}

/** Remembers imported shapes, or just `ids`, as the store has them now, to notice later edits. */
export function refreshOriginalShapes(
  core: VellumCoreModule,
  storeHandle: number,
  tracker: ImportedPdfAnnotationTracker,
  ids?: ReadonlySet<string>,
): void {
  if (!tracker.entries.size || ids?.size === 0) return;
  for (const mark of listStoreAnnotations(core, storeHandle)) {
    if (!keepsOriginal(mark) || (ids && !ids.has(mark.id))) continue;
    const entry = tracker.entries.get(mark.id);
    if (entry) entry.original = JSON.stringify(mark);
  }
}

/** Gives a shape without a name its id as `/NM`, so that replies can refer to it. */
function nameAnnotation(pdfium: PdfiumModule, page: number, index: number, id: string): boolean {
  const annot = pdfium._FPDFPage_GetAnnot(page, index);
  if (!annot) return false;
  try {
    setAnnotString(pdfium, annot, "NM", id);
    return true;
  } finally {
    pdfium._FPDFPage_CloseAnnot(annot);
  }
}

/**
 * Splits off the shapes on a page that nobody edited. Their annotation in the file is still right,
 * so a save leaves it alone instead of writing a new one with fewer entries (#4623). Returns the
 * marks to write and the imported ids to remove first. Flattening replaces every mark.
 */
export function splitUntouchedShapes(
  pdfium: PdfiumModule,
  page: number,
  marks: Annotation[],
  tracker: ImportedPdfAnnotationTracker | null | undefined,
  flatten: boolean,
): { written: Annotation[]; replaced: ReadonlySet<string> } {
  const replaced = new Set(tracker?.entries.keys());
  if (!tracker || tracker.pagesChanged || flatten) return { written: marks, replaced };
  const unedited = uneditedShapes(marks, tracker);
  const repliedTo = new Set(marks.map((mark) => mark.inReplyTo));
  const written = marks.filter((mark) => {
    const entry = tracker.entries.get(mark.id);
    if (!entry || mark.inReplyTo || !unedited.has(mark.id)) return true;
    const needsName = !entry.hasNm && repliedTo.has(mark.id);
    if (needsName && !nameAnnotation(pdfium, page, entry.annotIndex, mark.id)) return true;
    replaced.delete(mark.id);
    return false;
  });
  return { written, replaced };
}

/** Whether a page had imported annotations, which its export replaces. */
export function hasReplacedOnPage(
  tracker: ImportedPdfAnnotationTracker | null | undefined,
  pageIndex: number,
): boolean {
  if (!tracker || tracker.entries.size === 0) return false;
  if (tracker.pagesChanged) return true;
  for (const entry of tracker.entries.values()) {
    if (entry.pageIndex === pageIndex) return true;
  }
  return false;
}
