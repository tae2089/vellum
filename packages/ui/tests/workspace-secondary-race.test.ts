import type { Annotation, DocumentSource, LoadDocumentOptions } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { WorkspacePane } from "../src/controllers/workspace-pane.js";
import {
  restorePaneDocument,
  type WorkspaceTabSnapshot,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function snapshot(id: string, page: number, password?: string): WorkspaceTabSnapshot {
  return {
    source: `/fixture-${id}.pdf`,
    password,
    currentPage: page,
    zoom: page / 2,
    rotation: page === 2 ? 90 : 180,
    annotations: [
      {
        id: `note-${id}`,
        pageIndex: page - 1,
        rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "note", contents: "" },
      },
    ],
  };
}

const a = snapshot("a", 2, "placeholder-a");
const b = snapshot("b", 3, "placeholder-b");
const c = snapshot("c", 4);

function secondaryPane() {
  const sources = new Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>([
    ["a", a],
    ["b", b],
    ["c", c],
  ]);
  let epoch = 0;
  let visible: { source: DocumentSource } | null = null;
  const finishLoad = vi.fn(async (): Promise<void> => {});
  const loadDocument = vi.fn(async (source: DocumentSource, _options?: LoadDocumentOptions) => {
    visible = { source };
    await finishLoad();
  });
  const zoom = vi.fn();
  const rotate = vi.fn();
  const page = vi.fn();
  const add = vi.fn();
  const sync = vi.fn();
  const engine = {
    getState: () => ({ document: visible, loaded: !!visible, loading: false }),
    setZoom: (value: number) => zoom(visible?.source, value),
    rotateClockwise: () => rotate(visible?.source),
    listAnnotations: async () => [],
    addAnnotation: async (note: Annotation) => add(visible?.source, note),
  };
  const viewer = {
    getEngine: () => engine,
    getLastLoadedSource: () => visible?.source,
    loadDocument,
    goToPage: (value: number) => page(visible?.source, value),
    syncAnnotations: async () => sync(visible?.source),
  } as unknown as VellumViewerElement;

  function select(id: string) {
    const request = ++epoch;
    visible = null;
    return restorePaneDocument(
      viewer,
      null,
      { id, title: id, src: "" },
      "primary",
      sources,
      () => request === epoch,
    );
  }

  // Pause a load after the document becomes visible, before its promise resolves.
  function pauseNextLoad() {
    const started = deferred<void>();
    const finish = deferred<void>();
    finishLoad.mockImplementationOnce(() => {
      started.resolve();
      return finish.promise;
    });
    return { started: started.promise, finish: finish.resolve };
  }

  function expectRestored(...tabs: WorkspaceTabSnapshot[]) {
    expect(zoom.mock.calls).toEqual(tabs.map((tab) => [tab.source, tab.zoom]));
    expect(rotate.mock.calls).toEqual(
      tabs.flatMap((tab) => Array.from({ length: (tab.rotation ?? 0) / 90 }, () => [tab.source])),
    );
    expect(page.mock.calls).toEqual(tabs.map((tab) => [tab.source, tab.currentPage]));
    expect(add.mock.calls).toEqual(
      tabs.flatMap((tab) => tab.annotations.map((note) => [tab.source, note])),
    );
    expect(sync.mock.calls).toEqual(tabs.map((tab) => [tab.source]));
  }
  return { select, sources, pauseNextLoad, loadDocument, expectRestored };
}

describe("Secondary tab ownership during consecutive loads (#1341)", () => {
  it("pairs each document with its own options, annotations and viewport", async () => {
    const pane = secondaryPane();
    await pane.select("a");
    await pane.select("b");
    await pane.select("c");
    expect(pane.loadDocument.mock.calls).toEqual([
      [a.source, { password: a.password }],
      [b.source, { password: b.password }],
      [c.source, undefined],
    ]);
    pane.expectRestored(a, b, c);
  });

  it("does not apply A's late load to B after switching tabs", async () => {
    const pane = secondaryPane();
    const first = pane.pauseNextLoad();
    const pending = pane.select("a");
    await first.started;
    await pane.select("b");
    first.finish();
    await pending;
    expect(pane.loadDocument.mock.calls).toEqual([
      [a.source, { password: a.password }],
      [b.source, { password: b.password }],
    ]);
    pane.expectRestored(b);
  });

  it("only restores the newest A when switching A to B and back to the same source", async () => {
    const pane = secondaryPane();
    const first = pane.pauseNextLoad();
    const pendingA = pane.select("a");
    await first.started;
    const second = pane.pauseNextLoad();
    const pendingB = pane.select("b");
    await second.started;
    const latest = { ...snapshot("updated", 5, "placeholder-updated"), source: a.source };
    pane.sources.set("a", latest);
    await pane.select("a");
    second.finish();
    first.finish();
    await Promise.all([pendingA, pendingB]);
    expect(pane.loadDocument.mock.calls).toEqual([
      [a.source, { password: a.password }],
      [b.source, { password: b.password }],
      [latest.source, { password: latest.password }],
    ]);
    pane.expectRestored(latest);
  });

  it("never passes delayed A or B credentials into the final passwordless C load", async () => {
    const pane = secondaryPane();
    const first = deferred<WorkspaceTabSnapshot>();
    const second = deferred<WorkspaceTabSnapshot>();
    pane.sources.set("a", first.promise);
    pane.sources.set("b", second.promise);
    const pendingA = pane.select("a");
    const pendingB = pane.select("b");
    await pane.select("c");
    second.resolve(b);
    first.resolve(a);
    await Promise.all([pendingA, pendingB]);
    expect(pane.loadDocument.mock.calls).toEqual([[c.source, undefined]]);
    pane.expectRestored(c);
  });
});

describe("Workspace pane ownership during annotation restoration (#1341)", () => {
  it.each(["interrupted", "partial", "complete"] as const)(
    "permits saving only a fully restored tab when restoration is %s",
    async (outcome) => {
      const pane = new WorkspacePane();
      const annotations = [...a.annotations, { ...a.annotations[0], id: "second-note" }];
      const sources = new Map([["a", { source: a.source, annotations }]]);
      let epoch = 0;
      let document: { source: DocumentSource } | null = null;
      const ownedAtLoad: boolean[] = [];
      const ownedDuringRestore: boolean[] = [];
      const engine = {
        getState: () => ({ document, loaded: !!document, loading: false }),
        listAnnotations: async () => [],
        addAnnotation: vi.fn(async (note: Annotation) => {
          ownedDuringRestore.push(pane.owns(viewer, "a"));
          if (outcome === "interrupted") pane.select("b", viewer);
          if (outcome === "partial" && note.id === "second-note") {
            throw new Error("Synthetic annotation failure");
          }
          return note.id;
        }),
      };
      const viewer = {
        getEngine: () => engine,
        getLoadEpoch: () => epoch,
        getLastLoadedSource: () => document?.source ?? null,
        clearDocument: () => {
          epoch++;
          document = null;
        },
        loadDocument: async (source: DocumentSource) => {
          epoch++;
          document = { source };
          pane.onLoad(viewer, "a");
          ownedAtLoad.push(pane.owns(viewer, "a"));
        },
        syncAnnotations: async () => {},
      } as unknown as VellumViewerElement;

      const current = pane.select("a", viewer);
      await pane.restore(
        viewer,
        null,
        { id: "a", src: "", title: "A" },
        "primary",
        sources,
        current,
        true,
      );
      expect(ownedAtLoad).toEqual([false]);
      expect(ownedDuringRestore).toEqual(outcome === "interrupted" ? [false] : [false, false]);
      expect(pane.owns(viewer, "a")).toBe(outcome === "complete");
      expect(pane.owns(viewer, "b")).toBe(false);
    },
  );
});
