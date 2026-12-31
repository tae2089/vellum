import type { Annotation } from "../annotation-types.js";
import type { PageInfo } from "../types.js";
import { clearStoreHistoryJournal, seedStoreHistoryBase } from "./annotation-history-scrub.js";
import { readShapeNote } from "./annotation-shape-note.js";
import { addStoreAnnotation } from "./annotation-store-bridge.js";
import { type ApplyBorderStyle, borderStyleReader } from "./pdfium-annot-border.js";
import {
  createAnnotationKindFromPdf,
  type ImportedPdfAnnotationEntry,
  type ImportedPdfAnnotationTracker,
  parseAnnotStatus,
  parsePdfDateToIso,
  readAnnotRect,
  readAnnotReplyParentId,
  readAnnotString,
  resolveAnnotColor,
} from "./pdfium-annot-import.js";
import { refreshOriginalShapes } from "./pdfium-annot-untouched.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

export const MAX_IMPORTED_ANNOTATIONS = 5_000;
const TRACKERS = new Map<number, ImportedPdfAnnotationTracker>();

const buildFallbackAnnotId = (pageIndex: number, annotIndex: number): string =>
  `pdf-annot-p${pageIndex}-${annotIndex}`;

function indexPageAnnotations(
  pdfium: PdfiumModule,
  page: number,
  pageIndex: number,
  count: number,
): { indexToId: Map<number, string>; indexHasNm: Map<number, boolean> } {
  const indexToId = new Map<number, string>();
  const indexHasNm = new Map<number, boolean>();
  for (let i = 0; i < count; i++) {
    const annot = pdfium._FPDFPage_GetAnnot(page, i);
    if (!annot) continue;
    try {
      const nm = readAnnotString(pdfium, annot, "NM").trim();
      indexToId.set(i, nm || buildFallbackAnnotId(pageIndex, i));
      indexHasNm.set(i, Boolean(nm));
    } finally {
      pdfium._FPDFPage_CloseAnnot(annot);
    }
  }
  return { indexToId, indexHasNm };
}

// PDFium renders a stamp appearance with FPDF_ANNOT. A fallback label or
// missing appearance still needs the editor's signature bitmap.
function rendersSignature(pdfium: PdfiumModule, annot: number): boolean {
  const hidden = 2 | 32; // Hidden or NoView
  if ((pdfium._FPDFAnnot_GetFlags?.(annot) ?? 0) & hidden) return false;
  if (pdfium._FPDFAnnot_GetObjectCount?.(annot) !== 1) return false;
  const object = pdfium._FPDFAnnot_GetObject?.(annot, 0);
  return !!object && pdfium._FPDFPageObj_GetType(object) === 3; // FPDF_PAGEOBJ_IMAGE
}

export function renderedSignatureIds(storeHandle: number) {
  const ids: string[] = [];
  for (const entry of TRACKERS.get(storeHandle)?.entries.values() ?? []) {
    if (entry.renderedSignature) ids.push(entry.id);
  }
  return ids.length ? { renderedSignatureIds: ids } : {};
}

function readSingleAnnotation(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  annotIndex: number,
  indexToId: ReadonlyMap<number, string>,
  hasNm: boolean,
  borderStyle?: ApplyBorderStyle,
): { annotation: Annotation; entry: ImportedPdfAnnotationEntry } | null {
  const subtype = pdfium._FPDFAnnot_GetSubtype(annot);
  const rect = readAnnotRect(pdfium, page, annot, pageInfo);
  if (!rect) return null;
  const parsedKind = createAnnotationKindFromPdf(pdfium, page, annot, subtype, rect, pageInfo);
  if (!parsedKind) return null;
  borderStyle?.(annot, parsedKind.kind, pageInfo.width);
  const id = indexToId.get(annotIndex) ?? buildFallbackAnnotId(pageInfo.pageIndex, annotIndex);
  const authorRaw = readAnnotString(pdfium, annot, "T").trim();
  const dateRaw =
    readAnnotString(pdfium, annot, "CreationDate") || readAnnotString(pdfium, annot, "M");
  const status = parseAnnotStatus(readAnnotString(pdfium, annot, "State"));
  const inReplyTo = readAnnotReplyParentId(pdfium, page, annot, indexToId);
  const squareWithoutAppearance =
    parsedKind.kind.type === "rectangle" &&
    withWasmBuffers(
      pdfium,
      ({ utf8 }) => pdfium._FPDFAnnot_HasKey?.(annot, utf8("AP", "annotation appearance")) === 0,
    );
  return {
    annotation: {
      id,
      pageIndex: pageInfo.pageIndex,
      rect,
      color: resolveAnnotColor(pdfium, annot, parsedKind.colorOverride, borderStyle?.color),
      author: authorRaw || null,
      createdAt: parsePdfDateToIso(dateRaw),
      ...readShapeNote(pdfium, annot, parsedKind.kind),
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(status ? { status } : {}),
      kind: parsedKind.kind,
    },
    entry: {
      id,
      hasNm,
      pageIndex: pageInfo.pageIndex,
      annotIndex,
      ...(squareWithoutAppearance && { squareWithoutAppearance }),
    },
  };
}

export function readPageAnnotations(
  pdfium: PdfiumModule,
  page: number,
  pageInfo: PageInfo,
  remaining: number,
  borderStyle?: ApplyBorderStyle,
): { annotations: Annotation[]; entries: ImportedPdfAnnotationEntry[] } {
  const count = pdfium._FPDFPage_GetAnnotCount(page);
  if (count <= 0) return { annotations: [], entries: [] };
  const { indexToId, indexHasNm } = indexPageAnnotations(pdfium, page, pageInfo.pageIndex, count);
  const annotations: Annotation[] = [];
  const entries: ImportedPdfAnnotationEntry[] = [];
  for (let i = 0; i < count && annotations.length < remaining; i++) {
    const annot = pdfium._FPDFPage_GetAnnot(page, i);
    if (!annot) continue;
    try {
      const read = readSingleAnnotation(
        pdfium,
        page,
        annot,
        pageInfo,
        i,
        indexToId,
        indexHasNm.get(i) === true,
        borderStyle,
      );
      if (read) {
        if (read.annotation.kind.type === "signature" && rendersSignature(pdfium, annot)) {
          read.entry.renderedSignature = true;
        }
        annotations.push(read.annotation);
        entries.push(read.entry);
      }
    } finally {
      pdfium._FPDFPage_CloseAnnot(annot);
    }
  }
  return { annotations, entries };
}

function canReadPdfAnnotations(pdfium: PdfiumModule): boolean {
  return (
    typeof pdfium._FPDFPage_GetAnnotCount === "function" &&
    typeof pdfium._FPDFPage_GetAnnot === "function" &&
    typeof pdfium._FPDFAnnot_GetSubtype === "function"
  );
}

function addImportedPageBatch(
  core: VellumCoreModule,
  storeHandle: number,
  result: { annotations: Annotation[]; entries: ImportedPdfAnnotationEntry[] },
  tracker: ImportedPdfAnnotationTracker,
): { added: number; limitHit: boolean } {
  let added = 0;
  for (let i = 0; i < result.annotations.length; i++) {
    const annot = result.annotations[i];
    const entry = result.entries[i];
    if (!annot || !entry) continue;
    try {
      addStoreAnnotation(core, storeHandle, annot);
      tracker.entries.set(annot.id, entry);
      added += 1;
    } catch {
      return { added, limitHit: true };
    }
  }
  return { added, limitHit: false };
}

/**
 * Imports supported embedded PDF annotations into a freshly created Rust annotation
 * store so normally saved PDFs reopen with editable annotations, replies, and metadata (#1625).
 */
export function importPdfAnnotationsIntoStore(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  core: VellumCoreModule,
  storeHandle: number,
  bytes?: Uint8Array,
): number {
  if (!docHandle || !storeHandle || !canReadPdfAnnotations(pdfium)) return 0;
  const tracker: ImportedPdfAnnotationTracker = { entries: new Map(), pagesChanged: false };
  const importedAnnotations: Annotation[] = [];
  let imported = 0;
  const borderStyle = borderStyleReader(pdfium, docHandle, () => bytes);
  for (const pageInfo of pages) {
    const remaining = MAX_IMPORTED_ANNOTATIONS - imported;
    if (remaining <= 0) break;
    const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
    if (!page) continue;
    try {
      const batchData = readPageAnnotations(pdfium, page, pageInfo, remaining, borderStyle);
      const batch = addImportedPageBatch(core, storeHandle, batchData, tracker);
      for (let i = 0; i < batch.added; i++) {
        const annot = batchData.annotations[i];
        if (annot) importedAnnotations.push(annot);
      }
      imported += batch.added;
      if (batch.limitHit) break;
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }
  refreshOriginalShapes(core, storeHandle, tracker);
  if (tracker.entries.size > 0) TRACKERS.set(storeHandle, tracker);
  seedStoreHistoryBase(storeHandle, importedAnnotations);
  return imported;
}

export const getImportedPdfAnnotations = (storeHandle: number) => TRACKERS.get(storeHandle) ?? null;

export function clearImportedPdfAnnotations(storeHandle: number): void {
  TRACKERS.delete(storeHandle);
  clearStoreHistoryJournal(storeHandle);
}

export function cloneImportedPdfAnnotations(
  storeHandle: number,
): ImportedPdfAnnotationTracker | null {
  const tracker = TRACKERS.get(storeHandle);
  if (!tracker) return null;
  return {
    pagesChanged: tracker.pagesChanged,
    entries: new Map([...tracker.entries.entries()].map(([k, v]) => [k, { ...v }])),
  };
}

export function restoreImportedPdfAnnotations(
  storeHandle: number,
  snapshot: ImportedPdfAnnotationTracker | null,
): void {
  if (snapshot) TRACKERS.set(storeHandle, snapshot);
  else TRACKERS.delete(storeHandle);
}

export function migrateImportedPdfAnnotations(
  oldStoreHandle: number,
  newStoreHandle: number,
  removedIds: ReadonlySet<string>,
): void {
  const oldTracker = TRACKERS.get(oldStoreHandle);
  if (!oldTracker) return;
  const nextEntries = new Map<string, ImportedPdfAnnotationEntry>();
  for (const [id, entry] of oldTracker.entries) {
    if (!removedIds.has(id)) nextEntries.set(id, { ...entry });
  }
  if (nextEntries.size > 0) {
    TRACKERS.set(newStoreHandle, { entries: nextEntries, pagesChanged: oldTracker.pagesChanged });
  }
}

export function markImportedAnnotPagesChanged(storeHandle: number): void {
  const tracker = TRACKERS.get(storeHandle);
  if (tracker) tracker.pagesChanged = true;
}

function shouldRemoveAnnotFromPage(
  pdfium: PdfiumModule,
  annot: number,
  pageIndex: number,
  annotIndex: number,
  tracker: ImportedPdfAnnotationTracker,
  targetIds?: ReadonlySet<string>,
): string | null {
  const nm = readAnnotString(pdfium, annot, "NM").trim();
  if (nm) {
    const entry = tracker.entries.get(nm);
    if (!entry) return null;
    if (targetIds && !targetIds.has(nm)) return null;
    return nm;
  }
  if (tracker.pagesChanged) return null;
  for (const [id, entry] of tracker.entries) {
    if (entry.hasNm || entry.pageIndex !== pageIndex || entry.annotIndex !== annotIndex) continue;
    if (targetIds && !targetIds.has(id)) return null;
    return id;
  }
  return null;
}

function consumeRemovedEntry(
  tracker: ImportedPdfAnnotationTracker,
  matchedId: string,
  pageIndex: number,
  removedIndex: number,
): void {
  tracker.entries.delete(matchedId);
  for (const entry of tracker.entries.values()) {
    if (entry.pageIndex === pageIndex && entry.annotIndex > removedIndex) {
      entry.annotIndex -= 1;
    }
  }
}

/**
 * Removes tracked imported annotations from a PDFium page in reverse index order
 * without touching unsupported annotations (`/Widget`, `/Link`, `/Popup`, etc.).
 */
export function removeTrackedAnnotationsFromPage(
  pdfium: PdfiumModule,
  page: number,
  pageIndex: number,
  tracker: ImportedPdfAnnotationTracker | null | undefined,
  targetIds?: ReadonlySet<string>,
  consumeFromTracker = false,
): number {
  if (
    !tracker ||
    tracker.entries.size === 0 ||
    typeof pdfium._FPDFPage_RemoveAnnot !== "function"
  ) {
    return 0;
  }
  const count = pdfium._FPDFPage_GetAnnotCount(page);
  let removed = 0;
  for (let i = count - 1; i >= 0; i--) {
    const annot = pdfium._FPDFPage_GetAnnot(page, i);
    if (!annot) continue;
    let matchedId: string | null = null;
    try {
      matchedId = shouldRemoveAnnotFromPage(pdfium, annot, pageIndex, i, tracker, targetIds);
    } finally {
      pdfium._FPDFPage_CloseAnnot(annot);
    }
    if (!matchedId || !pdfium._FPDFPage_RemoveAnnot(page, i)) continue;
    removed += 1;
    if (consumeFromTracker) consumeRemovedEntry(tracker, matchedId, pageIndex, i);
  }
  return removed;
}

/**
 * Removes modified/deleted imported annotations from the live PDFium document so
 * deleted/moved marks do not remain painted as stale ghosts underneath the UI overlay.
 */
export function syncLivePdfAnnotationsRemoved(
  pdfium: PdfiumModule,
  docHandle: number,
  storeHandle: number,
  ids: ReadonlySet<string> | "all",
  pages: PageInfo[],
): number {
  const tracker = TRACKERS.get(storeHandle);
  if (
    !tracker ||
    tracker.entries.size === 0 ||
    typeof pdfium._FPDFPage_RemoveAnnot !== "function"
  ) {
    return 0;
  }
  const targetIds = ids === "all" ? undefined : ids;
  let totalRemoved = 0;
  for (const pageInfo of pages) {
    const hasRelevant =
      !targetIds ||
      [...targetIds].some((id) => {
        const entry = tracker.entries.get(id);
        return entry && (tracker.pagesChanged || entry.pageIndex === pageInfo.pageIndex);
      });
    if (!hasRelevant) continue;
    const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
    if (!page) continue;
    try {
      totalRemoved += removeTrackedAnnotationsFromPage(
        pdfium,
        page,
        pageInfo.pageIndex,
        tracker,
        targetIds,
        true,
      );
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }
  return totalRemoved;
}
