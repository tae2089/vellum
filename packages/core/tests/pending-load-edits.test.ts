import { describe, expect, it, vi } from "vitest";
import { AdapterLoad } from "../src/adapters/adapter-load.js";
import type { Annotation } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

const note: Annotation = {
  id: "note",
  pageIndex: 0,
  rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  color: { r: 5, g: 10, b: 15, a: 255 },
  author: null,
  createdAt: null,
  kind: { type: "note", contents: "Fixture" },
};
const applied = { pagesModified: 1, removedObjects: 1, appliedRegions: 1 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function pause() {
  const entered = deferred<void>();
  const complete = deferred<void>();
  return {
    entered: entered.promise,
    wait() {
      entered.resolve();
      return complete.promise;
    },
    finish: complete.resolve,
    fail: complete.reject,
  };
}

function documentInfo(title: string, pageCount: number): DocumentInfo {
  return {
    title,
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width: 600,
      height: 800,
      rotation: 0,
    })),
    outline: [],
  };
}

async function loadingReplacement() {
  const loads = new AdapterLoad();
  const started = deferred<void>();
  const replacement = deferred<boolean>();
  const documents = { a: documentInfo("A", 3), b: documentInfo("B", 5) };
  let active: keyof typeof documents = "a";
  const writes: Record<keyof typeof documents, string[]> = { a: [], b: [] };
  let response = () => Promise.resolve();
  let searchReady = () => Promise.resolve();

  // As in a Worker request, the target is fixed on dispatch. Only its answer can be late.
  function edit<T>(method: string, result: T) {
    writes[active].push(method);
    return response().then(() => result);
  }

  const adapter: DocumentAdapter = {
    id: "reused",
    canHandle: () => true,
    async load(source, options) {
      const check = loads.begin(options);
      const next = source.bytes[0] === 1 ? "a" : "b";
      if (next === "b") {
        started.resolve();
        if (!(await replacement.promise)) {
          throw new VellumError("DOCUMENT_OPEN_FAILED", "Replacement unavailable");
        }
      }
      check.commit(() => {
        active = next;
      });
      return documents[next];
    },
    renderPage: vi.fn(),
    dispose: () => loads.invalidate(),
    async search(query) {
      expect(active).toBe("a");
      await searchReady();
      return {
        query,
        matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }] }],
      };
    },
    addAnnotation: (item) => edit("add", item.id),
    updateAnnotation: () => edit("update", true),
    removeAnnotation: () => edit("remove", true),
    clearAnnotations: () => edit("clear", true),
    undo: () => edit("undo", true),
    redo: () => edit("redo", true),
    importXfdf: () => edit("import", 1),
    setFormFieldValue: () => edit("form", true),
    setLayerVisibility: () => edit("layers", undefined),
    deletePage: () => edit("delete", documentInfo(documents[active].title, 2)),
    movePage: () => edit("move", documentInfo(documents[active].title, 3)),
    rotatePage: () => edit("rotate", documentInfo(documents[active].title, 3)),
    mergeDocument: () => edit("merge", documentInfo(documents[active].title, 4)),
    applyRedactions: () => edit("redact", applied),
  };
  const engine = new VellumEngine({ adapters: [adapter] });
  await engine.load(new Uint8Array([1]));
  const opening = engine.load(new Uint8Array([2]));
  await started.promise;
  expect(engine.getState()).toMatchObject({ loaded: true, loading: true });
  expect(engine.getState().document).toBe(documents.a);

  return {
    engine,
    writes,
    holdSearch() {
      const gate = pause();
      searchReady = gate.wait;
      return gate;
    },
    holdEdits() {
      const gate = pause();
      response = gate.wait;
      return gate;
    },
    async fail() {
      replacement.resolve(false);
      await expect(opening).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
      expect(engine.getState()).toMatchObject({ loaded: true, loading: false });
      expect(engine.getState().document).toBe(documents.a);
    },
    async commit() {
      replacement.resolve(true);
      await expect(opening).resolves.toBe(documents.b);
      engine.setCurrentPage(5);
      engine.setZoom(1.5);
      const revision = engine.getEditRevision();
      return () => {
        expect(engine.getState().document).toBe(documents.b);
        expect(engine.getState()).toMatchObject({
          loading: false,
          loaded: true,
          currentPage: 5,
          zoom: 1.5,
          errorCode: null,
        });
        expect(writes.b).toEqual([]);
        expect(engine.isDocumentDirty()).toBe(false);
        expect(engine.getEditRevision()).toBe(revision);
        expect(engine.getPendingEdits()).toBeNull();
      };
    },
  };
}

function expectDiscarded(result: PromiseSettledResult<unknown>) {
  if (result.status !== "rejected") throw new Error("An obsolete edit succeeded");
  expect(result.reason).toBeInstanceOf(VellumError);
  expect(result.reason.code).toBe("PAGE_OPERATION_FAILED");
}

const delayedEdits: [string, (engine: VellumEngine) => Promise<unknown>][] = [
  ["add", (engine) => engine.addAnnotation(note)],
  ["update", (engine) => engine.updateAnnotation(note)],
  ["remove", (engine) => engine.removeAnnotation(note.id)],
  ["clear", (engine) => engine.clearAnnotations()],
  ["undo", (engine) => engine.undo()],
  ["redo", (engine) => engine.redo()],
  ["import", (engine) => engine.importXfdf("<xfdf/>")],
  ["form", (engine) => engine.setFormFieldValue(0, 0, true)],
  ["layers", (engine) => engine.setLayerVisibility([1])],
  ["delete", (engine) => engine.deletePage(0)],
  ["move", (engine) => engine.movePage(0, 1)],
  ["rotate", (engine) => engine.rotatePage(0, 90)],
  ["merge", (engine) => engine.mergeDocument(new Uint8Array([3]))],
  ["redact", (engine) => engine.applyRedactions([note])],
  ["redact", (engine) => engine.redactSearchMatches("fixture")],
];

describe("edits dispatched on A while opening B with the same adapter (#1714)", () => {
  it("discards a search result before it can trigger redaction on the replacement", async () => {
    const { engine, holdSearch, commit, writes } = await loadingReplacement();
    const search = holdSearch();
    const result = Promise.allSettled([engine.redactSearchMatches("fixture")]);
    await search.entered;
    const checkB = await commit();
    search.finish();
    expectDiscarded((await result)[0]);
    expect(writes.a).toEqual([]);
    checkB();
    engine.dispose();
  });

  it("discards a delayed local merge source before invoking the adapter on B", async () => {
    const { engine, commit, writes } = await loadingReplacement();
    const reading = deferred<void>();
    const contents = deferred<ArrayBuffer>();
    const source = new Blob([new Uint8Array([3])], { type: "application/pdf" });
    vi.spyOn(source, "arrayBuffer").mockImplementation(() => {
      reading.resolve();
      return contents.promise;
    });
    const result = Promise.allSettled([engine.mergeDocument(source)]);
    await reading.promise;
    const checkB = await commit();
    contents.resolve(new Uint8Array([3]).buffer);
    expectDiscarded((await result)[0]);
    expect(writes.a).toEqual([]);
    checkB();
    engine.dispose();
  });

  it.each(delayedEdits)(
    "rejects a late %s result without changing B (case %#)",
    async (method, run) => {
      const { engine, holdEdits, commit, writes } = await loadingReplacement();
      const edit = holdEdits();
      const result = Promise.allSettled([run(engine)]);
      await edit.entered;
      expect(writes.a).toEqual([method]);
      const waiting = engine.getPendingEdits();
      expect(waiting).toBeInstanceOf(Promise);
      const checkB = await commit();
      edit.finish();
      expectDiscarded((await result)[0]);
      await expect(waiting).resolves.toBeUndefined();
      checkB();
      engine.dispose();
    },
  );

  it("keeps B's own pending edit independent when the previous response arrives", async () => {
    const { engine, commit, holdEdits, writes } = await loadingReplacement();
    const previous = holdEdits();
    const result = Promise.allSettled([engine.addAnnotation(note)]);
    await previous.entered;
    const checkB = await commit();
    checkB();
    const revision = engine.getEditRevision();
    const current = holdEdits();
    const changed = engine.setFormFieldValue(0, 0, true);
    await current.entered;
    const waiting = engine.getPendingEdits();
    expect(waiting).toBeInstanceOf(Promise);
    previous.finish();
    expectDiscarded((await result)[0]);
    expect(engine.getPendingEdits()).toBe(waiting);
    expect(engine.getEditRevision()).toBe(revision);
    expect(engine.isDocumentDirty()).toBe(false);
    current.finish();
    await expect(changed).resolves.toBe(true);
    expect(engine.getEditRevision()).toBe(revision + 1);
    expect(engine.isDocumentDirty()).toBe(true);
    expect(engine.getPendingEdits()).toBeNull();
    expect(writes).toEqual({ a: ["add"], b: ["form"] });
    engine.dispose();
  });

  it("discards a late error reported by A's worker after the adapter moves to B", async () => {
    const { engine, holdEdits, commit } = await loadingReplacement();
    const edit = holdEdits();
    const result = Promise.allSettled([engine.setFormFieldValue(0, 0, true)]);
    await edit.entered;
    const checkB = await commit();
    edit.fail(new VellumError("DOCUMENT_NOT_LOADED", "Old worker disposed"));
    expectDiscarded((await result)[0]);
    checkB();
    engine.dispose();
  });

  it("allows immediate edits on the visible document without carrying its changes into B", async () => {
    const { engine, commit, writes } = await loadingReplacement();
    const generation = engine.getDocumentGeneration();
    await expect(engine.addAnnotation(note)).resolves.toBe(note.id);
    await expect(engine.setFormFieldValue(0, 0, true)).resolves.toBe(true);
    await expect(engine.deletePage(0)).resolves.toMatchObject({ title: "A", pageCount: 2 });
    await expect(engine.redactSearchMatches("fixture")).resolves.toEqual(applied);
    expect(engine.getState()).toMatchObject({
      loading: true,
      document: { title: "A", pageCount: 2 },
    });
    expect(engine.isDocumentDirty()).toBe(true);
    expect(writes.a).toEqual(["add", "form", "delete", "redact"]);
    expect(engine.getDocumentGeneration()).toBe(generation);
    const checkB = await commit();
    expect(engine.getDocumentGeneration()).not.toBe(generation);
    checkB();
    engine.dispose();
  });

  it("keeps a pending redaction and subsequent edits on A when B fails", async () => {
    const { engine, holdSearch, fail, writes } = await loadingReplacement();
    const search = holdSearch();
    const redacting = engine.redactSearchMatches("fixture");
    await search.entered;
    await fail();
    search.finish();
    await expect(redacting).resolves.toEqual(applied);
    await expect(engine.addAnnotation(note)).resolves.toBe(note.id);
    await expect(engine.setFormFieldValue(0, 0, true)).resolves.toBe(true);
    await expect(engine.deletePage(0)).resolves.toMatchObject({ title: "A", pageCount: 2 });
    expect(writes).toEqual({ a: ["redact", "add", "form", "delete"], b: [] });
    expect(engine.isDocumentDirty()).toBe(true);
    expect(engine.getPendingEdits()).toBeNull();
    engine.dispose();
  });
});
