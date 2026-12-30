import type { Annotation, DocumentSource } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { WorkspacePane } from "../src/controllers/workspace-pane.js";
import {
  isModifiedSnapshot,
  type WorkspaceTabSnapshot,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

const tab = { id: "a", title: "A", src: "/a.pdf" };
const note: Annotation = {
  id: "note",
  pageIndex: 0,
  rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
  color: { r: 0, g: 0, b: 0, a: 255 },
  author: null,
  createdAt: null,
  kind: { type: "note", contents: "" },
};
type Sources = Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mount(pane: WorkspacePane) {
  let epoch = 0;
  let source: DocumentSource | null = null;
  let document: { mimeType: string } | null = null;
  let annotations: Annotation[] = [];
  let revision = 0;
  let dirty = false;
  let pending: Promise<void> | null = null;
  const engine = {
    getState: () => ({ loaded: !!document, document, loading: false }),
    getEditRevision: () => revision,
    getPendingEdits: () => pending,
    isDocumentDirty: () => dirty,
    listAnnotations: vi.fn(async () => [...annotations]),
    addAnnotation: vi.fn(async (item: Annotation) => {
      annotations.push(item);
      revision++;
      return item.id;
    }),
  };
  const replace = (next: DocumentSource | null) => {
    epoch++;
    source = next;
    document = next ? { mimeType: "application/pdf" } : null;
    annotations = [];
    dirty = false;
    pending = null;
  };
  const loadDocument = vi.fn(async (next: DocumentSource) => {
    replace(next);
    pane.onLoad(viewer, tab.id);
  });
  const saveDocument = vi.fn(async () => new Uint8Array([1, 2, 3]));
  const viewer = {
    getLoadEpoch: () => epoch,
    getLastLoadedSource: () => source,
    getEngine: () => engine,
    clearDocument: () => replace(null),
    loadDocument,
    saveDocument,
  } as unknown as VellumViewerElement;
  function editPage() {
    dirty = true;
    revision++;
  }
  function startEdit() {
    const task = deferred<boolean>();
    pending = task.promise.then((changed) => {
      if (changed) editPage();
      pending = null;
    });
    return task.resolve;
  }
  async function restore(sources: Sources, primary?: VellumViewerElement) {
    const current = pane.select(tab.id, viewer);
    await pane.restore(viewer, primary ? () => primary : null, tab, tab.id, sources, current, true);
  }
  return { viewer, engine, loadDocument, saveDocument, editPage, startEdit, restore };
}

function capture(pane: WorkspacePane, viewer: VellumViewerElement, sources: Sources) {
  expect(pane.capture(viewer, tab, sources)).toBe(true);
  const result = sources.get(tab.id);
  if (!(result instanceof Promise)) throw new Error("Missing snapshot promise");
  return result;
}

describe("Workspace reset and unsaved edits (#1189)", () => {
  it("keeps edits across split checkpoints but never passes them to a replacement file", async () => {
    const pane = new WorkspacePane(tab.id);
    const live = mount(pane);
    await live.loadDocument(tab.src);
    expect(pane.hasUnsavedChanges()).toBe(false);
    await live.engine.addAnnotation(note);
    pane.checkpoint(tab.id);
    expect(pane.edited(tab.id)).toBe(false);
    expect(pane.hasUnsavedChanges()).toBe(true);
    await live.loadDocument("/another.pdf");
    expect(pane.hasUnsavedChanges()).toBe(false);
    live.editPage();
    const saved = deferred<boolean>();
    pane.checkpoint(tab.id, saved.promise);
    saved.resolve(true);
    await saved.promise;
    expect(pane.edited(tab.id)).toBe(false);
    expect(pane.hasUnsavedChanges()).toBe(true);
    live.viewer.clearDocument();
    expect(pane.hasUnsavedChanges()).toBe(false);
  });

  it.each(["pages", "annotations"])(
    "remembers modified %s over repeated tab switches",
    async (kind) => {
      const pane = new WorkspacePane(tab.id);
      const live = mount(pane);
      const sources: Sources = new Map();
      await live.loadDocument(tab.src);
      if (kind === "pages") live.editPage();
      else await live.engine.addAnnotation(note);
      pane.checkpoint(tab.id);
      for (let i = 0; i < 2; i++) {
        const saving = capture(pane, live.viewer, sources);
        pane.select("b", live.viewer);
        expect(isModifiedSnapshot(saving)).toBe(true);
        const saved = await saving;
        expect(isModifiedSnapshot(saved)).toBe(true);
        expect(isModifiedSnapshot(saving)).toBe(true);
        expect(pane.hasUnsavedChanges()).toBe(false);
        await live.restore(sources);
        expect(pane.owns(live.viewer, tab.id)).toBe(true);
        expect(live.engine.isDocumentDirty()).toBe(false);
        expect(pane.edited(tab.id)).toBe(false);
        expect(pane.hasUnsavedChanges()).toBe(true);
      }
      if (kind === "annotations") expect(live.engine.addAnnotation).toHaveBeenCalledTimes(3);
      else expect(live.saveDocument).toHaveBeenCalledOnce();
    },
  );

  it.each([true, false])(
    "protects a pending edit and records its final changed=%s result",
    async (changed) => {
      const pane = new WorkspacePane(tab.id);
      const live = mount(pane);
      await live.loadDocument(tab.src);
      const finish = live.startEdit();
      expect(pane.hasUnsavedChanges()).toBe(true);
      const saving = capture(pane, live.viewer, new Map());
      pane.select("b", live.viewer);
      expect(pane.hasUnsavedChanges()).toBe(true);
      expect(isModifiedSnapshot(saving)).toBe(true);
      finish(changed);
      expect(isModifiedSnapshot(await saving)).toBe(changed);
      expect(isModifiedSnapshot(saving)).toBe(changed);
      expect(pane.hasUnsavedChanges()).toBe(false);
    },
  );

  it("detects an edit started while the first snapshot read is still pending", async () => {
    const pane = new WorkspacePane(tab.id);
    const live = mount(pane);
    await live.loadDocument(tab.src);
    const read = deferred<Annotation[]>();
    live.engine.listAnnotations.mockReturnValueOnce(read.promise);
    const saving = capture(pane, live.viewer, new Map());
    expect(isModifiedSnapshot(saving)).toBe(false);
    const finish = live.startEdit();
    expect(isModifiedSnapshot(saving)).toBe(true);
    finish(true);
    read.resolve([]);
    expect(isModifiedSnapshot(await saving)).toBe(true);
    expect(live.engine.listAnnotations).toHaveBeenCalledTimes(2);
  });

  it("does not treat restored annotations or an untouched mirror as new edits", async () => {
    const primary = new WorkspacePane(tab.id);
    const live = mount(primary);
    const sources: Sources = new Map([[tab.id, { source: tab.src, annotations: [note] }]]);
    await live.restore(sources);
    expect(live.engine.addAnnotation).toHaveBeenCalledOnce();
    expect(primary.hasUnsavedChanges()).toBe(false);
    const clean = capture(primary, live.viewer, sources);
    expect(isModifiedSnapshot(clean)).toBe(false);
    expect(isModifiedSnapshot(await clean)).toBe(false);
    live.editPage();
    primary.checkpoint(tab.id);
    const secondary = new WorkspacePane(tab.id);
    const copy = mount(secondary);
    await copy.restore(sources, live.viewer);
    expect(copy.engine.addAnnotation).toHaveBeenCalledOnce();
    expect(secondary.owns(copy.viewer, tab.id)).toBe(true);
    expect(secondary.hasUnsavedChanges()).toBe(false);
    expect(primary.hasUnsavedChanges()).toBe(true);
    expect(isModifiedSnapshot(clean)).toBe(false);
    await copy.engine.addAnnotation({ ...note, id: "second" });
    expect(secondary.hasUnsavedChanges()).toBe(true);
  });

  it("ignores a late failed save after reset, even with the original source map intact", async () => {
    const report = vi.fn();
    const stay = vi.fn(() => true);
    const pane = new WorkspacePane(tab.id, report, stay);
    const old = mount(pane);
    await old.loadDocument(tab.src);
    old.editPage();
    const delay = deferred<void>();
    old.saveDocument.mockImplementationOnce(async () => {
      await delay.promise;
      throw new Error("Delayed failure");
    });
    capture(pane, old.viewer, new Map());
    const pending = pane.saving;
    const current = pane.select("b", old.viewer);
    pane.reset(tab.id);
    expect(current()).toBe(false);
    expect(pane.saving).toBeNull();
    expect(pane.hasUnsavedChanges()).toBe(false);
    const fresh = mount(pane);
    await fresh.loadDocument("/new.pdf");
    delay.resolve();
    await expect(pending).resolves.toBe(false);
    expect(report).not.toHaveBeenCalled();
    expect(stay).not.toHaveBeenCalled();
    expect(pane.owns(old.viewer, tab.id)).toBe(false);
    expect(pane.owns(fresh.viewer, tab.id)).toBe(true);
    expect(pane.hasUnsavedChanges()).toBe(false);
  });

  it("cannot apply a delayed restore to a new workspace with the same tab id", async () => {
    const pane = new WorkspacePane(tab.id);
    const old = mount(pane);
    const saved = deferred<WorkspaceTabSnapshot>();
    const restoring = old.restore(new Map([[tab.id, saved.promise]]));
    pane.reset(tab.id);
    saved.resolve({ source: tab.src, annotations: [note], modified: true });
    await restoring;
    expect(old.loadDocument).not.toHaveBeenCalled();
    expect(pane.hasUnsavedChanges()).toBe(false);
    const fresh = mount(pane);
    await fresh.loadDocument(tab.src);
    expect(pane.owns(fresh.viewer, tab.id)).toBe(true);
  });
});
