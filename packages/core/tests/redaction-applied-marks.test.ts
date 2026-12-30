import { afterEach, describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import {
  clearStoreHistoryJournal,
  recordJournalAdd,
  recordJournalRemove,
  recordJournalUndo,
  recordJournalUpdate,
  scrubStoreAnnotationsForRedactions,
} from "../src/worker/annotation-history-scrub.js";
import {
  addStoreAnnotation,
  getStoreHistoryState,
  listStoreAnnotations,
  removeStoreAnnotation,
  undoStore,
  updateStoreAnnotation,
} from "../src/worker/annotation-store-bridge.js";
import { handleAnnotationWorkerRequest } from "../src/worker/pdf-worker-annot.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

const area = { x: 0.2, y: 0.2, width: 0.3, height: 0.1 };
const elsewhere = { x: 0.2, y: 0.7, width: 0.3, height: 0.1 };

const annotation = (
  id: string,
  rect: Annotation["rect"],
  kind: Annotation["kind"] = { type: "redact", overlayText: null, applied: false },
): Annotation => ({
  id,
  pageIndex: 0,
  rect,
  color: { r: 0, g: 0, b: 0, a: 255 },
  author: null,
  createdAt: null,
  kind,
});

describe.skipIf(!HAS_WASM)("#4543 marks whose area was permanently redacted", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const run of cleanup.splice(0)) run();
  });
  const track = (core: VellumCoreModule, store: number) => {
    cleanup.push(() => {
      clearStoreHistoryJournal(store);
      core._vellum_rs_store_destroy(store);
    });
    return store;
  };
  const open = async () => {
    const { core } = await loadWasm();
    const store = track(core, core._vellum_rs_store_create());
    const ids = (handle: number) => listStoreAnnotations(core, handle).map((a) => a.id);
    return {
      ids,
      add(a: Annotation) {
        const before = listStoreAnnotations(core, store);
        addStoreAnnotation(core, store, a);
        recordJournalAdd(core, store, before, a);
      },
      remove(id: string) {
        const before = listStoreAnnotations(core, store);
        removeStoreAnnotation(core, store, id);
        recordJournalRemove(core, store, before, listStoreAnnotations(core, store));
      },
      move(from: Annotation, to: Annotation) {
        const before = listStoreAnnotations(core, store);
        updateStoreAnnotation(core, store, to);
        recordJournalUpdate(core, store, before, from, to);
      },
      /** Sends an update the way the viewer does, and tells whether it changed anything. */
      update(storeHandle: number, next: Annotation) {
        const response = handleAnnotationWorkerRequest(
          { requireStore: () => ({ core, storeHandle }) } as unknown as PdfiumRuntime,
          { id: 1, type: "updateAnnotation", annotation: next },
        );
        return response?.ok && response.type === "updateAnnotation" && response.changed;
      },
      redact(rect: Annotation["rect"]) {
        const result = scrubStoreAnnotationsForRedactions(core, store, [{ pageIndex: 0, rect }]);
        const handle = result.newStoreHandle ? track(core, result.newStoreHandle) : store;
        return { result, handle };
      },
      /** Every set of annotations that undoing step by step can bring back. */
      undoAll(handle: number) {
        const seen: string[][] = [];
        while (getStoreHistoryState(core, handle).canUndo && undoStore(core, handle)) {
          recordJournalUndo(handle);
          seen.push(ids(handle));
        }
        return seen;
      },
    };
  };

  it("are gone and cannot be brought back by undo", async () => {
    const store = await open();
    store.add(annotation("kept", elsewhere, { type: "note", contents: "kept" }));
    store.add(annotation("mark", area));
    const { result, handle } = store.redact(area);
    expect(store.ids(handle)).toEqual(["kept"]);
    expect(store.undoAll(handle)).toEqual([[]]);
    // A mark is not document content, so it is not reported as a removed object.
    expect(result.removedCurrentCount).toBe(0);
  });

  it("cannot come back when they were deleted before the redaction", async () => {
    const store = await open();
    store.add(annotation("mark", area));
    store.remove("mark");
    const { handle } = store.redact(area);
    expect(store.undoAll(handle).flat()).toEqual([]);
  });

  it("stay when only part of their area was redacted", async () => {
    const store = await open();
    store.add(annotation("mark", area));
    const { handle } = store.redact({ ...area, width: area.width / 2 });
    expect(store.ids(handle)).toEqual(["mark"]);
  });

  it("stay when they were moved away from the redacted area", async () => {
    const store = await open();
    store.add(annotation("mark", area));
    store.move(annotation("mark", area), annotation("mark", elsewhere));
    const { handle } = store.redact(area);
    expect(store.ids(handle)).toEqual(["mark"]);
  });

  it("come back at the new position when a move was already on its way", async () => {
    const store = await open();
    const mark = annotation("mark", area);
    store.add(mark);
    const { handle } = store.redact(area);
    expect(store.update(handle, mark)).toBe(false);
    expect(store.ids(handle)).toEqual([]);
    const moved = { ...mark, rect: elsewhere };
    expect(store.update(handle, moved)).toBe(true);
    expect(store.ids(handle)).toEqual(["mark"]);
    expect(store.update(handle, { ...annotation("unknown", elsewhere) })).toBe(false);
    expect(store.undoAll(handle)).toEqual([[]]);
  });
});
