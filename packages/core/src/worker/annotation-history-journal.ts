import type { Annotation } from "../annotation-types.js";
import { rotateAnnotationForHistory } from "./annotation-redaction-geometry.js";
import { listStoreAnnotations } from "./annotation-store-bridge.js";
import type { VellumCoreModule } from "./pdfium-types.js";

const MAX_UNDO_HISTORY = 200;

export type HistoryEntry =
  | { type: "add"; annotation: Annotation }
  | { type: "remove"; removed: Annotation[] }
  | { type: "update"; previous: Annotation; next: Annotation }
  | { type: "replaceAll"; previous: Annotation[]; next: Annotation[] };

export interface StoreJournal {
  base: Annotation[];
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  /** Marks a redaction removed. A move sent before the viewer learned of that restores them. */
  spentMarks?: Annotation[];
}

export const JOURNALS = new Map<number, StoreJournal>();

export function cloneAnnot(a: Annotation): Annotation {
  return structuredClone(a);
}

export function ensureJournal(
  core: VellumCoreModule,
  storeHandle: number,
  seed?: readonly Annotation[],
): StoreJournal {
  let journal = JOURNALS.get(storeHandle);
  if (!journal) {
    journal = {
      base: seed ? seed.map(cloneAnnot) : listStoreAnnotations(core, storeHandle).map(cloneAnnot),
      undo: [],
      redo: [],
    };
    JOURNALS.set(storeHandle, journal);
  }
  return journal;
}

export function clearStoreHistoryJournal(storeHandle: number): void {
  JOURNALS.delete(storeHandle);
}

export function cloneStoreHistorySnapshot(storeHandle: number): StoreJournal | null {
  const j = JOURNALS.get(storeHandle);
  return j ? structuredClone(j) : null;
}

export function restoreStoreHistorySnapshot(
  storeHandle: number,
  snapshot: StoreJournal | null,
): void {
  if (snapshot) JOURNALS.set(storeHandle, snapshot);
  else JOURNALS.delete(storeHandle);
}

export function seedStoreHistoryBase(
  storeHandle: number,
  annotations: readonly Annotation[],
): void {
  JOURNALS.set(storeHandle, { base: annotations.map(cloneAnnot), undo: [], redo: [] });
}

/** Corrects what a mark was when it was imported, so that Undo returns to the right value. */
export function patchHistoryBase(storeHandle: number, annotation: Annotation): void {
  const journal = JOURNALS.get(storeHandle);
  if (journal)
    journal.base = journal.base.map((a) => (a.id === annotation.id ? cloneAnnot(annotation) : a));
}

function pushEntry(journal: StoreJournal, entry: HistoryEntry): void {
  journal.undo.push(entry);
  if (journal.undo.length > MAX_UNDO_HISTORY) {
    journal.undo.splice(0, journal.undo.length - MAX_UNDO_HISTORY);
  }
  journal.redo.length = 0;
}

export function recordJournalAdd(
  core: VellumCoreModule,
  storeHandle: number,
  beforeBase: readonly Annotation[],
  added: Annotation,
): void {
  pushEntry(ensureJournal(core, storeHandle, beforeBase), {
    type: "add",
    annotation: cloneAnnot(added),
  });
}

export function recordJournalRemove(
  core: VellumCoreModule,
  storeHandle: number,
  beforeList: readonly Annotation[],
  afterList: readonly Annotation[],
): void {
  const afterIds = new Set(afterList.map((a) => a.id));
  const removed = beforeList.filter((a) => !afterIds.has(a.id)).map(cloneAnnot);
  if (removed.length === 0) return;
  pushEntry(ensureJournal(core, storeHandle, beforeList), { type: "remove", removed });
}

export function recordJournalUpdate(
  core: VellumCoreModule,
  storeHandle: number,
  beforeList: readonly Annotation[],
  previous: Annotation,
  next: Annotation,
): void {
  pushEntry(ensureJournal(core, storeHandle, beforeList), {
    type: "update",
    previous: cloneAnnot(previous),
    next: cloneAnnot(next),
  });
}

export function recordJournalReplaceAll(
  core: VellumCoreModule,
  storeHandle: number,
  previous: readonly Annotation[],
  next: readonly Annotation[],
): void {
  pushEntry(ensureJournal(core, storeHandle, previous), {
    type: "replaceAll",
    previous: previous.map(cloneAnnot),
    next: next.map(cloneAnnot),
  });
}

export function recordJournalUndo(storeHandle: number): void {
  const journal = JOURNALS.get(storeHandle);
  const entry = journal?.undo.pop();
  if (journal && entry) journal.redo.push(entry);
}

export function recordJournalRedo(storeHandle: number): void {
  const journal = JOURNALS.get(storeHandle);
  const entry = journal?.redo.pop();
  if (journal && entry) journal.undo.push(entry);
}

function mapEntryAnnots(
  entry: HistoryEntry,
  fn: (a: Annotation) => Annotation | null,
): HistoryEntry | null {
  switch (entry.type) {
    case "add": {
      const next = fn(entry.annotation);
      return next ? { type: "add", annotation: next } : null;
    }
    case "remove": {
      const removed = entry.removed.map(fn).filter((a): a is Annotation => a !== null);
      return removed.length > 0 ? { type: "remove", removed } : null;
    }
    case "update": {
      const previous = fn(entry.previous);
      const next = fn(entry.next);
      return previous && next ? { type: "update", previous, next } : null;
    }
    case "replaceAll": {
      const previous = entry.previous.map(fn).filter((a): a is Annotation => a !== null);
      const next = entry.next.map(fn).filter((a): a is Annotation => a !== null);
      return { type: "replaceAll", previous, next };
    }
  }
}

function applyRemap(storeHandle: number, fn: (a: Annotation) => Annotation | null): void {
  const j = JOURNALS.get(storeHandle);
  if (!j) return;
  j.base = j.base.map(fn).filter((a): a is Annotation => a !== null);
  j.undo = j.undo.map((e) => mapEntryAnnots(e, fn)).filter((e): e is HistoryEntry => e !== null);
  j.redo = j.redo.map((e) => mapEntryAnnots(e, fn)).filter((e): e is HistoryEntry => e !== null);
}

export function remapJournalForDeletePage(storeHandle: number, deletedPageIndex: number): void {
  applyRemap(storeHandle, (a) => {
    if (a.pageIndex === deletedPageIndex) return null;
    return a.pageIndex > deletedPageIndex ? { ...a, pageIndex: a.pageIndex - 1 } : a;
  });
}

export function remapJournalForMovePage(
  storeHandle: number,
  fromIndex: number,
  toIndex: number,
): void {
  if (fromIndex === toIndex) return;
  applyRemap(storeHandle, (a) => {
    let pageIndex = a.pageIndex;
    if (pageIndex === fromIndex) pageIndex = toIndex;
    else if (fromIndex < toIndex && pageIndex > fromIndex && pageIndex <= toIndex) pageIndex -= 1;
    else if (fromIndex > toIndex && pageIndex >= toIndex && pageIndex < fromIndex) pageIndex += 1;
    return pageIndex === a.pageIndex ? a : { ...a, pageIndex };
  });
}

export function remapJournalForRotatePage(
  storeHandle: number,
  pageIndex: number,
  deltaDegrees: 90 | 180 | 270,
): void {
  applyRemap(storeHandle, (a) =>
    a.pageIndex === pageIndex ? rotateAnnotationForHistory(a, deltaDegrees) : a,
  );
}

// Workspace restores one final value per id. Keep new marks in insertion order
// (a parent must precede its replies), but replay edits to existing marks at
// their last applied command. Normal list/render order must never change.
export function workspaceReplayOrder(annotations: Annotation[], journal?: StoreJournal) {
  if (!journal?.undo.length) return annotations;
  const rank = new Map<string, number>();
  const added = new Set<string>();
  journal.undo.forEach((entry, index) => {
    if (entry.type === "replaceAll") {
      rank.clear();
      added.clear();
    } else if (entry.type === "add") {
      added.add(entry.annotation.id);
      rank.set(entry.annotation.id, index);
    } else if (entry.type === "update" && !added.has(entry.next.id)) {
      rank.set(entry.next.id, index);
    }
  });
  return [...annotations].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}
