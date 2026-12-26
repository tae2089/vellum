import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

const note: Annotation = {
  id: "note",
  pageIndex: 0,
  rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  color: { r: 1, g: 2, b: 3, a: 255 },
  author: null,
  createdAt: null,
  kind: { type: "note", contents: "Sample" },
};
const source = new Uint8Array([1]);
const applied = { pagesModified: 1, removedObjects: 1, appliedRegions: 1 };
const unchanged = { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };

function documentInfo(pageCount = 2): DocumentInfo {
  return {
    title: "Sample",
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

async function openDocument(overrides: Partial<DocumentAdapter> = {}) {
  const adapter: DocumentAdapter = {
    id: "revision-test",
    canHandle: () => true,
    load: async () => documentInfo(),
    renderPage: async () => {},
    dispose: () => {},
    ...overrides,
  };
  const engine = new VellumEngine({ adapters: [adapter] });
  await engine.load(source);
  return engine;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function expectTracked(engine: VellumEngine, request: Promise<unknown>) {
  const pending = engine.getPendingEdits();
  expect(pending).toBeInstanceOf(Promise);
  await pending;
  expect(engine.getPendingEdits()).toBeNull();
  await request;
}

describe("Engine edit revision for workspace snapshots (#1359)", () => {
  it("counts every successful page edit, even after the first one marked the PDF dirty", async () => {
    const engine = await openDocument({
      rotatePage: async () => documentInfo(),
      movePage: async () => documentInfo(),
      deletePage: async () => documentInfo(1),
      mergeDocument: async () => documentInfo(3),
    });
    expect(engine.getEditRevision()).toBe(0);
    await expectTracked(engine, engine.rotatePage(0));
    expect(engine.getEditRevision()).toBe(1);
    expect(engine.isDocumentDirty()).toBe(true);
    await expectTracked(engine, engine.movePage(1, 0));
    expect(engine.getEditRevision()).toBe(2);
    await expectTracked(engine, engine.deletePage(1));
    expect(engine.getEditRevision()).toBe(3);
    await expectTracked(engine, engine.mergeDocument(source));
    expect(engine.getEditRevision()).toBe(4);
  });

  it("counts form, layer, region and search redactions across loads without resetting the counter", async () => {
    const engine = await openDocument({
      setFormFieldValue: async () => true,
      setLayerVisibility: async () => {},
      applyRedactions: async () => applied,
      search: async (query) => ({
        query,
        matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }] }],
      }),
    });
    const operations = [
      () => engine.setFormFieldValue(0, 1, "sample"),
      () => engine.setLayerVisibility([5]),
      () => engine.applyRedactions([note]),
      () => engine.redactSearchMatches("sample"),
    ];
    for (const [index, edit] of operations.entries()) {
      expect(engine.isDocumentDirty()).toBe(false);
      await expectTracked(engine, edit());
      expect(engine.isDocumentDirty()).toBe(true);
      expect(engine.getEditRevision()).toBe(index + 1);
      await engine.load(source);
      expect(engine.getEditRevision()).toBe(index + 1);
    }
    engine.clear();
    expect(engine.getEditRevision()).toBe(operations.length);
  });

  it("counts each annotation operation once without changing the PDF dirty flag", async () => {
    const engine = await openDocument({
      addAnnotation: async (annotation) => annotation.id,
      updateAnnotation: async () => true,
      removeAnnotation: async () => true,
      clearAnnotations: async () => true,
      undo: async () => true,
      redo: async () => true,
      importXfdf: async () => 3,
    });
    const operations = [
      () => engine.addAnnotation(note),
      () => engine.updateAnnotation({ ...note, author: "Editor" }),
      () => engine.removeAnnotation(note.id),
      () => engine.undo(),
      () => engine.redo(),
      () => engine.importXfdf("<xfdf/>"),
      () => engine.clearAnnotations(),
    ];
    for (const [index, edit] of operations.entries()) {
      await expectTracked(engine, edit());
      expect(engine.getEditRevision()).toBe(index + 1);
      expect(engine.isDocumentDirty()).toBe(false);
    }
  });

  it("counts an empty XFDF replacement only if it removed annotations", async () => {
    let annotations = [note];
    const engine = await openDocument({
      listAnnotations: async () => annotations,
      importXfdf: async () => {
        annotations = [];
        return 0;
      },
    });
    await engine.importXfdf("<xfdf/>", { mode: "replace" });
    expect(engine.getEditRevision()).toBe(1);
    await engine.importXfdf("<xfdf/>", { mode: "replace" });
    expect(engine.getEditRevision()).toBe(1);
    expect(engine.isDocumentDirty()).toBe(false);
  });

  it("ignores navigation, reads, saves, no-ops and unsupported operations", async () => {
    const engine = await openDocument({
      addAnnotation: async () => "",
      updateAnnotation: async () => false,
      removeAnnotation: async () => false,
      clearAnnotations: async () => false,
      undo: async () => false,
      importXfdf: async () => 0,
      setFormFieldValue: async () => false,
      movePage: async () => documentInfo(),
      applyRedactions: async () => unchanged,
      saveDocument: async () => source,
    });
    engine.setZoom(2);
    engine.setCurrentPage(2);
    engine.rotateClockwise();
    await engine.listAnnotations();
    await engine.saveDocument();
    await engine.addAnnotation(note);
    await engine.updateAnnotation(note);
    await engine.removeAnnotation(note.id);
    await engine.clearAnnotations();
    await engine.undo();
    await engine.redo();
    await engine.importXfdf("<xfdf/>");
    await engine.setFormFieldValue(0, 0, "");
    await engine.setLayerVisibility([]);
    await engine.movePage(0, 0);
    await engine.applyRedactions([]);
    await engine.applyRedactions([note]);
    await engine.redactSearchMatches("missing");
    expect(engine.getEditRevision()).toBe(0);
    expect(engine.isDocumentDirty()).toBe(false);
  });

  it("propagates adapter errors without recording edits", async () => {
    const error = new Error("Synthetic adapter failure");
    const reject = async () => {
      throw error;
    };
    const engine = await openDocument({
      addAnnotation: reject,
      importXfdf: reject,
      deletePage: reject,
      setFormFieldValue: reject,
      setLayerVisibility: reject,
      applyRedactions: reject,
    });
    await expect(engine.addAnnotation(note)).rejects.toBe(error);
    await expect(engine.importXfdf("<xfdf/>")).rejects.toBe(error);
    await expect(engine.deletePage(0)).rejects.toBe(error);
    await expect(engine.setFormFieldValue(0, 0, true)).rejects.toBe(error);
    await expect(engine.setLayerVisibility([1])).rejects.toBe(error);
    await expect(engine.applyRedactions([note])).rejects.toBe(error);
    expect(engine.getEditRevision()).toBe(0);
    expect(engine.isDocumentDirty()).toBe(false);
  });

  it.each(["reload", "clear", "dispose"])("rejects late edit results after %s", async (action) => {
    const { promise: pending, resolve: finish } = deferred<void>();
    const engine = await openDocument({
      addAnnotation: () => pending.then(() => note.id),
      importXfdf: () => pending.then(() => 2),
      setFormFieldValue: () => pending.then(() => true),
      setLayerVisibility: () => pending,
      applyRedactions: () => pending.then(() => applied),
      deletePage: () => pending.then(() => documentInfo(1)),
    });
    const edits = [
      engine.addAnnotation(note),
      engine.importXfdf("<xfdf/>"),
      engine.setFormFieldValue(0, 0, true),
      engine.setLayerVisibility([1]),
      engine.applyRedactions([note]),
    ];
    const deletion = engine.deletePage(0);
    const wait = engine.getPendingEdits();
    expect(wait).toBeInstanceOf(Promise);
    if (action === "reload") await engine.load(source);
    else if (action === "clear") engine.clear();
    else engine.dispose();
    expect(engine.getPendingEdits()).toBeNull();
    finish();
    await expect(deletion).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    for (const edit of edits)
      await expect(edit).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    await expect(wait).resolves.toBeUndefined();
    expect(engine.getEditRevision()).toBe(0);
    expect(engine.isDocumentDirty()).toBe(false);
  });
});

describe("Pending workspace edits (#1359)", () => {
  it("waits for overlapping edits, including failures, until the new revision is observable", async () => {
    const annotation = deferred<string>();
    const change = deferred<boolean>();
    const page = deferred<DocumentInfo>();
    const engine = await openDocument({
      addAnnotation: () => annotation.promise,
      setFormFieldValue: () => change.promise,
      deletePage: () => page.promise,
    });
    expect(engine.getPendingEdits()).toBeNull();
    const first = engine.addAnnotation(note);
    const second = engine.setFormFieldValue(0, 1, true);
    const wait = engine.getPendingEdits();
    if (!wait) throw new Error("Expected pending edits");
    let settled = false;
    const observed = wait.then(() => {
      settled = true;
      return {
        revision: engine.getEditRevision(),
        dirty: engine.isDocumentDirty(),
        pages: engine.getState().document?.pageCount,
      };
    });
    const third = engine.deletePage(0);
    annotation.resolve(note.id);
    await first;
    expect(settled).toBe(false);
    const error = new Error("Synthetic form failure");
    change.reject(error);
    await expect(second).rejects.toBe(error);
    expect(settled).toBe(false);
    expect(engine.getEditRevision()).toBe(1);
    expect(engine.isDocumentDirty()).toBe(false);
    page.resolve(documentInfo(1));
    await expect(observed).resolves.toEqual({ revision: 2, dirty: true, pages: 1 });
    await third;
    expect(engine.getPendingEdits()).toBeNull();
  });

  it("resolves the wait when the only edit fails and rejects the original request", async () => {
    const merge = deferred<DocumentInfo>();
    const engine = await openDocument({ mergeDocument: () => merge.promise });
    const edit = engine.mergeDocument(source);
    const wait = engine.getPendingEdits();
    const error = new Error("Synthetic merge failure");
    merge.reject(error);
    await expect(edit).rejects.toBe(error);
    await expect(wait).resolves.toBeUndefined();
    expect(engine.getPendingEdits()).toBeNull();
    expect(engine.getEditRevision()).toBe(0);
    expect(engine.isDocumentDirty()).toBe(false);
  });

  it("keeps two pending operations independent when the same adapter reloads", async () => {
    const old = deferred<string>();
    const current = deferred<void>();
    const engine = await openDocument({
      addAnnotation: () => old.promise,
      setLayerVisibility: () => current.promise,
    });
    const first = engine.addAnnotation(note);
    const previousWait = engine.getPendingEdits();
    await engine.load(source);
    expect(engine.getPendingEdits()).toBeNull();
    const second = engine.setLayerVisibility([7]);
    const currentWait = engine.getPendingEdits();
    old.resolve(note.id);
    await expect(first).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    await expect(previousWait).resolves.toBeUndefined();
    expect(engine.getPendingEdits()).toBeInstanceOf(Promise);
    expect(engine.getEditRevision()).toBe(0);
    current.resolve();
    await expect(currentWait).resolves.toBeUndefined();
    expect(engine.getEditRevision()).toBe(1);
    expect(engine.isDocumentDirty()).toBe(true);
    expect(engine.getPendingEdits()).toBeNull();
    await second;
  });

  it("does not wait for a read or save when no edit is in flight", async () => {
    const barrier = deferred<void>();
    const engine = await openDocument({
      listAnnotations: () => barrier.promise.then(() => [note]),
      saveDocument: () => barrier.promise.then(() => source),
    });
    const reads = [engine.listAnnotations(), engine.saveDocument()];
    engine.setZoom(2);
    engine.rotateClockwise();
    expect(engine.getPendingEdits()).toBeNull();
    barrier.resolve();
    await Promise.all(reads);
  });
});
