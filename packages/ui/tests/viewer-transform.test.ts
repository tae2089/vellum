import type { DocumentInfo, VellumEngine, ViewerState } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { subscribeViewerState } from "../src/controllers/viewer-connect.js";

const documentInfo: DocumentInfo = {
  title: "sample.pdf",
  mimeType: "application/pdf",
  pageCount: 2,
  pages: [0, 1].map((pageIndex) => ({ pageIndex, width: 600, height: 800, rotation: 0 })),
  outline: [],
};

function subscribe() {
  let state: ViewerState = {
    loaded: false,
    loading: false,
    loadProgress: null,
    document: null,
    error: null,
    errorCode: null,
    zoom: 1,
    rotation: 0,
    currentPage: 1,
    crossOriginIsolated: false,
  };
  // Emit consecutive engine updates synchronously, before queued refreshes can run.
  const listeners = new Set<(next: ViewerState) => void>();
  const engine: Pick<VellumEngine, "getState" | "subscribe"> = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
  };
  const host = {
    getEngine: () => engine as VellumEngine,
    viewerState: state,
    isConnected: true,
  };
  const renderer = { cacheRevision: 0 };
  const refresh = vi.fn();
  const unsubscribe = subscribeViewerState(host, renderer, refresh);
  function update(patch: Partial<ViewerState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  }
  update({ loaded: true, document: documentInfo });
  return { host, renderer, refresh, update, unsubscribe };
}

describe("Viewer transform subscription (#1633)", () => {
  it("updates document and page state without refreshing the transform", async () => {
    const { host, update, refresh } = subscribe();
    expect(host.viewerState.document).toBe(documentInfo);
    update({ currentPage: 2 });
    expect(host.viewerState.currentPage).toBe(2);
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();

    const next = { ...documentInfo, title: "other.pdf" };
    update({ document: next, currentPage: 1, zoom: 1.5, rotation: 90 });
    await Promise.resolve();
    expect(host.viewerState.document).toBe(next);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([{ zoom: 1.5 }, { rotation: 90 }] as const)(
    "defers a same-document transform %o for one microtask",
    async (transform) => {
      const { host, update, refresh } = subscribe();
      update(transform);
      expect(host.viewerState).toMatchObject(transform);
      expect(refresh).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(refresh).toHaveBeenCalledTimes(1);
    },
  );

  it("coalesces consecutive changes and schedules the next batch independently", async () => {
    const { host, update, refresh } = subscribe();
    update({ zoom: 1.25 });
    update({ rotation: 90 });
    update({ zoom: 2 });
    expect(host.viewerState).toMatchObject({ zoom: 2, rotation: 90 });
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    update({ rotation: 180 });
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("skips a duplicate refresh when an explicit action invalidates the cache", async () => {
    const { renderer, update, refresh } = subscribe();
    update({ zoom: 1.5 });
    renderer.cacheRevision += 1;
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
    update({ zoom: 2 });
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("discards a queued transform after replacing the document, even with the same title", async () => {
    const { host, update, refresh } = subscribe();
    update({ rotation: 90 });
    const replacement = { ...documentInfo };
    update({ document: replacement });
    await Promise.resolve();
    expect(host.viewerState.document).toBe(replacement);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("does not refresh a disconnected host", async () => {
    const { host, update, refresh } = subscribe();
    update({ zoom: 2 });
    host.isConnected = false;
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops both queued refreshes and future state updates on unsubscribe", async () => {
    const { host, update, refresh, unsubscribe } = subscribe();
    update({ zoom: 1.5 });
    unsubscribe();
    update({ zoom: 2 });
    await Promise.resolve();
    expect(host.viewerState.zoom).toBe(1.5);
    expect(refresh).not.toHaveBeenCalled();
  });
});
