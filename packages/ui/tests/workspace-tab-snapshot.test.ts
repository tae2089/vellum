import type { Annotation, DocumentSource } from "@vellum/core";
import { describe, expect, it, vi } from "vitest";
import {
  syncSecondaryPaneViewer,
  type WorkspaceTabSnapshot,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

const tab = { id: "a", title: "A.pdf", src: "/a.pdf" };
const snapshot: WorkspaceTabSnapshot = {
  source: "/saved.pdf",
  currentPage: 2,
  zoom: 1.5,
  annotations: [
    {
      id: "note",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "note", contents: "" },
    },
  ],
};

function pane() {
  const state = {
    source: "/initial.pdf" as DocumentSource,
    document: {},
    loaded: true,
    loading: false,
    error: null as string | null,
  };
  const engine = {
    getState: () => state,
    setZoom: vi.fn(),
    listAnnotations: vi.fn(async (): Promise<Annotation[]> => []),
    addAnnotation: vi.fn(),
  };
  const host = {
    getEngine: () => engine,
    getLastLoadedSource: () => state.source,
    loadDocument: vi.fn(async (source: DocumentSource) => {
      state.source = source;
      state.document = {};
    }),
    clearDocument: vi.fn(),
    goToPage: vi.fn(),
    syncAnnotations: vi.fn(),
  };
  return { state, engine, host, viewer: host as unknown as VellumViewerElement };
}

describe("Secondary pane snapshot races (#1370)", () => {
  it.each(["source", "document", "loading"])(
    "does not overwrite a user-selected file when %s changes during primary capture",
    async (change) => {
      const primary = pane();
      const { viewer, host, state } = pane();
      const pending = syncSecondaryPaneViewer(viewer, primary.viewer, tab, tab.id, new Map());
      if (change === "source") state.source = new File(["sample"], "new.pdf");
      if (change === "document") state.document = {};
      if (change === "loading") state.loading = true;
      await pending;
      expect(host.loadDocument).not.toHaveBeenCalled();
      expect(host.clearDocument).not.toHaveBeenCalled();
    },
  );

  it("leaves an in-progress secondary load untouched", async () => {
    const { viewer, host, state } = pane();
    state.loading = true;
    await syncSecondaryPaneViewer(viewer, null, tab, "other", new Map());
    expect(host.loadDocument).not.toHaveBeenCalled();
    expect(host.clearDocument).not.toHaveBeenCalled();
  });

  it("ignores a saved snapshot when the user selects another tab before it resolves", async () => {
    const { viewer, host } = pane();
    let selected = tab.id;
    const pending = syncSecondaryPaneViewer(
      viewer,
      null,
      tab,
      "other",
      new Map([[tab.id, Promise.resolve(snapshot)]]),
      () => selected === tab.id,
    );
    selected = "another";
    await pending;
    expect(host.loadDocument).not.toHaveBeenCalled();
    expect(host.clearDocument).not.toHaveBeenCalled();
  });

  it.each(["failed", "replaced", "deselected"])(
    "skips viewport and annotations when the load is %s",
    async (outcome) => {
      const { viewer, engine, state, host } = pane();
      let selected = true;
      host.loadDocument.mockImplementationOnce(async (source) => {
        state.source = source;
        if (outcome === "failed") state.error = "Load failed";
        if (outcome === "replaced") state.source = "/new.pdf";
        if (outcome === "deselected") selected = false;
      });
      await syncSecondaryPaneViewer(
        viewer,
        null,
        tab,
        "other",
        new Map([[tab.id, snapshot]]),
        () => selected,
      );
      expect(host.loadDocument).toHaveBeenCalledTimes(1);
      expect(engine.setZoom).not.toHaveBeenCalled();
      expect(host.goToPage).not.toHaveBeenCalled();
      expect(engine.listAnnotations).not.toHaveBeenCalled();
    },
  );

  it("stops restoring annotations if the document changes during annotation lookup", async () => {
    const { viewer, host, state, engine } = pane();
    engine.listAnnotations.mockImplementationOnce(async () => {
      state.document = {};
      return [];
    });
    await syncSecondaryPaneViewer(viewer, null, tab, "other", new Map([[tab.id, snapshot]]));
    expect(engine.listAnnotations).toHaveBeenCalledTimes(1);
    expect(engine.addAnnotation).not.toHaveBeenCalled();
    expect(host.syncAnnotations).not.toHaveBeenCalled();
  });

  it("restores the viewport and annotations on the current document", async () => {
    const { viewer, host, engine } = pane();
    await syncSecondaryPaneViewer(viewer, null, tab, "other", new Map([[tab.id, snapshot]]));
    expect(host.loadDocument).toHaveBeenCalledWith(snapshot.source, undefined);
    expect(engine.setZoom).toHaveBeenCalledWith(snapshot.zoom);
    expect(host.goToPage).toHaveBeenCalledWith(snapshot.currentPage);
    expect(engine.addAnnotation).toHaveBeenCalledWith(snapshot.annotations[0]);
    expect(host.syncAnnotations).toHaveBeenCalledTimes(1);
  });
});
