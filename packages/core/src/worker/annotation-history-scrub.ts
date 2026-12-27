import type { Annotation, RedactionRegion } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import {
  clearStoreHistoryJournal,
  cloneAnnot,
  cloneStoreHistorySnapshot,
  ensureJournal,
  type HistoryEntry,
  JOURNALS,
  recordJournalAdd,
  recordJournalRedo,
  recordJournalRemove,
  recordJournalReplaceAll,
  recordJournalUndo,
  recordJournalUpdate,
  remapJournalForDeletePage,
  remapJournalForMovePage,
  remapJournalForRotatePage,
  restoreStoreHistorySnapshot,
  type StoreJournal,
  seedStoreHistoryBase,
} from "./annotation-history-journal.js";
import { annotationIntersectsRedactions } from "./annotation-redaction-geometry.js";
import {
  addStoreAnnotation,
  listStoreAnnotations,
  removeStoreAnnotation,
  undoStore,
  updateStoreAnnotation,
} from "./annotation-store-bridge.js";
import type { VellumCoreModule } from "./pdfium-types.js";

export {
  clearStoreHistoryJournal,
  cloneStoreHistorySnapshot,
  recordJournalAdd,
  recordJournalRedo,
  recordJournalRemove,
  recordJournalReplaceAll,
  recordJournalUndo,
  recordJournalUpdate,
  remapJournalForDeletePage,
  remapJournalForMovePage,
  remapJournalForRotatePage,
  restoreStoreHistorySnapshot,
  seedStoreHistoryBase,
};

function collectEntryAnnotations(entry: HistoryEntry): Annotation[] {
  switch (entry.type) {
    case "add":
      return [entry.annotation];
    case "remove":
      return entry.removed;
    case "update":
      return [entry.previous, entry.next];
    case "replaceAll":
      return [...entry.previous, ...entry.next];
  }
}

function collectMaskedIds(
  current: readonly Annotation[],
  journal: StoreJournal,
  regions: readonly RedactionRegion[],
  extraMaskedIds?: ReadonlySet<string>,
): Set<string> {
  const allAnnots: Annotation[] = [...current, ...journal.base];
  for (const e of journal.undo) allAnnots.push(...collectEntryAnnotations(e));
  for (const e of journal.redo) allAnnots.push(...collectEntryAnnotations(e));

  const maskedIds = new Set<string>(extraMaskedIds);
  for (const a of allAnnots) {
    if (annotationIntersectsRedactions(a, regions)) maskedIds.add(a.id);
  }
  // Propagate to transitive replies linked to any masked annotation (#1558, #1589).
  let added = true;
  while (added) {
    added = false;
    for (const a of allAnnots) {
      if (a.inReplyTo && maskedIds.has(a.inReplyTo) && !maskedIds.has(a.id)) {
        maskedIds.add(a.id);
        added = true;
      }
    }
  }
  return maskedIds;
}

function scrubHistoryEntry(
  entry: HistoryEntry,
  maskedIds: ReadonlySet<string>,
  regions: readonly RedactionRegion[],
): HistoryEntry | null {
  const drop = (a: Annotation) => maskedIds.has(a.id) || annotationIntersectsRedactions(a, regions);
  switch (entry.type) {
    case "add":
      return drop(entry.annotation) ? null : entry;
    case "remove": {
      const kept = entry.removed.filter((a) => !drop(a));
      return kept.length > 0 ? { type: "remove", removed: kept } : null;
    }
    case "update":
      return drop(entry.previous) || drop(entry.next) ? null : entry;
    case "replaceAll": {
      const previous = entry.previous.filter((a) => !drop(a));
      const next = entry.next.filter((a) => !drop(a));
      if (JSON.stringify(previous) === JSON.stringify(next)) return null;
      return { type: "replaceAll", previous, next };
    }
  }
}

function replayEntryForward(
  core: VellumCoreModule,
  storeHandle: number,
  entry: HistoryEntry,
): void {
  if (entry.type === "add") {
    addStoreAnnotation(core, storeHandle, entry.annotation);
    return;
  }
  if (entry.type === "remove") {
    for (const item of entry.removed) removeStoreAnnotation(core, storeHandle, item.id);
    return;
  }
  if (entry.type === "update") {
    updateStoreAnnotation(core, storeHandle, entry.next);
    return;
  }
  core._vellum_rs_store_clear(storeHandle);
  for (const a of entry.next) addStoreAnnotation(core, storeHandle, a);
}

function entryMatchesMask(
  entry: HistoryEntry,
  maskedIds: ReadonlySet<string>,
  regions: readonly RedactionRegion[],
): boolean {
  return collectEntryAnnotations(entry).some(
    (a) => maskedIds.has(a.id) || annotationIntersectsRedactions(a, regions),
  );
}

function verifyCleanStore(
  core: VellumCoreModule,
  storeHandle: number,
  journal: StoreJournal,
  maskedIds: ReadonlySet<string>,
  regions: readonly RedactionRegion[],
): void {
  for (const a of listStoreAnnotations(core, storeHandle)) {
    if (maskedIds.has(a.id) || annotationIntersectsRedactions(a, regions)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: viewer annotation "${a.id}" remained in store after cleanup.`,
      );
    }
  }
  for (const entry of [...journal.undo, ...journal.redo]) {
    if (entryMatchesMask(entry, maskedIds, regions)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Redaction verification failed: masked annotation remained in edit history.",
      );
    }
  }
}

export interface StoreRedactionScrubResult {
  newStoreHandle: number | null;
  removedCurrentCount: number;
  removedHistoryCount: number;
  maskedIds: Set<string>;
}

function rebuildScrubbedStore(
  core: VellumCoreModule,
  cleanBase: readonly Annotation[],
  cleanCurrent: readonly Annotation[],
  cleanUndo: readonly HistoryEntry[],
  cleanRedo: readonly HistoryEntry[],
): { storeHandle: number; journal: StoreJournal } {
  const nextStore = core._vellum_rs_store_create();
  if (!nextStore) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Failed to allocate clean annotation store during redaction cleanup.",
    );
  }
  const cleanJournal: StoreJournal = {
    base: cleanBase.map(cloneAnnot),
    undo: [...cleanUndo],
    redo: [...cleanRedo],
  };
  try {
    const redoForward = [...cleanRedo].reverse();
    if (cleanUndo.length > 0 || redoForward.length > 0) {
      for (const a of cleanBase) addStoreAnnotation(core, nextStore, a);
      for (const e of cleanUndo) replayEntryForward(core, nextStore, e);
      for (const e of redoForward) replayEntryForward(core, nextStore, e);
      for (let i = 0; i < redoForward.length; i++) undoStore(core, nextStore);
    } else {
      for (const a of cleanCurrent) addStoreAnnotation(core, nextStore, a);
    }
    if (JSON.stringify(listStoreAnnotations(core, nextStore)) !== JSON.stringify(cleanCurrent)) {
      core._vellum_rs_store_clear(nextStore);
      for (const a of cleanCurrent) addStoreAnnotation(core, nextStore, a);
      cleanJournal.base = cleanCurrent.map(cloneAnnot);
      cleanJournal.undo = [];
      cleanJournal.redo = [];
    }
    return { storeHandle: nextStore, journal: cleanJournal };
  } catch (err) {
    core._vellum_rs_store_destroy(nextStore);
    throw err;
  }
}

/**
 * Scrubs all viewer-added, XFDF-imported, and PDF-imported annotations AND undo/redo
 * edit history overlapping `regions` (plus transitive replies), while keeping every
 * annotation and edit history entry outside the masked regions intact (#1589).
 */
export function scrubStoreAnnotationsForRedactions(
  core: VellumCoreModule,
  oldStoreHandle: number,
  regions: readonly RedactionRegion[],
  extraMaskedIds?: ReadonlySet<string>,
): StoreRedactionScrubResult {
  if (regions.length === 0 && (!extraMaskedIds || extraMaskedIds.size === 0)) {
    return {
      newStoreHandle: null,
      removedCurrentCount: 0,
      removedHistoryCount: 0,
      maskedIds: new Set(),
    };
  }
  const current = listStoreAnnotations(core, oldStoreHandle);
  const journal = ensureJournal(core, oldStoreHandle, current);
  const maskedIds = collectMaskedIds(current, journal, regions, extraMaskedIds);
  const drop = (a: Annotation) => maskedIds.has(a.id) || annotationIntersectsRedactions(a, regions);
  const removedCurrentCount = current.filter(drop).length;
  const origHistCount = journal.undo.length + journal.redo.length;
  const hasHistHit = [...journal.undo, ...journal.redo].some((e) =>
    entryMatchesMask(e, maskedIds, regions),
  );
  if (removedCurrentCount === 0 && !hasHistHit) {
    return { newStoreHandle: null, removedCurrentCount: 0, removedHistoryCount: 0, maskedIds };
  }
  const cleanUndo = journal.undo
    .map((e) => scrubHistoryEntry(e, maskedIds, regions))
    .filter((e): e is HistoryEntry => e !== null);
  const cleanRedo = journal.redo
    .map((e) => scrubHistoryEntry(e, maskedIds, regions))
    .filter((e): e is HistoryEntry => e !== null);
  const { storeHandle: nextStore, journal: cleanJournal } = rebuildScrubbedStore(
    core,
    journal.base.filter((a) => !drop(a)),
    current.filter((a) => !drop(a)),
    cleanUndo,
    cleanRedo,
  );
  try {
    verifyCleanStore(core, nextStore, cleanJournal, maskedIds, regions);
    JOURNALS.set(nextStore, cleanJournal);
    return {
      newStoreHandle: nextStore,
      removedCurrentCount,
      removedHistoryCount: Math.max(0, origHistCount - (cleanUndo.length + cleanRedo.length)),
      maskedIds,
    };
  } catch (err) {
    JOURNALS.delete(nextStore);
    core._vellum_rs_store_destroy(nextStore);
    throw err;
  }
}
