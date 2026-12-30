import { type VellumEngine, VellumError, type ViewerState } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  createViewerMountRuntime,
  handleViewerConnected,
  handleViewerDisconnected,
  type ViewerMountHost,
} from "../src/controllers/viewer-connect.js";

function mountedPdf(dirty: boolean) {
  const state: ViewerState = {
    loaded: true,
    loading: false,
    loadProgress: null,
    document: {
      title: "original.pdf",
      mimeType: "application/pdf",
      pages: [0, 1].map((pageIndex) => ({ pageIndex, width: 600, height: 800, rotation: 0 })),
      pageCount: 2,
      outline: [],
    },
    error: null,
    errorCode: null,
    currentPage: 2,
    zoom: 1.5,
    rotation: 90,
    crossOriginIsolated: true,
  };
  const saveDocument = vi.fn<VellumEngine["saveDocument"]>().mockResolvedValue(new Uint8Array([1]));
  const dispose = vi.fn();
  const engine: Partial<VellumEngine> = {
    getState: () => state,
    isDocumentDirty: () => dirty,
    getHistoryState: async () => ({ canUndo: false, canRedo: false }),
    listAnnotations: async () => [],
    setZoom: vi.fn(),
    rotateClockwise: vi.fn(),
    saveDocument,
    dispose,
  };
  const host = Object.assign(new EventTarget() as HTMLElement, {
    isConnected: true,
    locale: "en" as const,
    src: "/original.pdf",
    maxCachedPages: 14,
    viewerState: state,
    getEngine: () => engine as VellumEngine,
    loadDocument: vi.fn<ViewerMountHost["loadDocument"]>(),
    clearDocument: vi.fn(),
    goToPage: vi.fn(),
    syncAnnotations: vi.fn(async () => {}),
  });
  const onError = vi.fn();
  host.addEventListener("viewer-error", onError);
  const runtime = createViewerMountRuntime({
    setLimit: vi.fn(),
    initEngine: vi.fn(),
    setupObserver: vi.fn(),
    detachAll: vi.fn(),
    disposeRuntime: dispose,
    emitClosed: vi.fn(),
    onActivate: vi.fn(),
    onKeyDown: vi.fn(),
  });
  runtime.lastLoaded = { source: host.src };
  host.loadDocument.mockImplementation(async (source, options) => {
    runtime.lastLoaded = { source, options };
  });
  function disconnect() {
    host.isConnected = false;
    handleViewerDisconnected(host, runtime);
  }
  function reconnect() {
    host.isConnected = true;
    handleViewerConnected(host, runtime);
  }
  return { host, runtime, engine, saveDocument, dispose, onError, disconnect, reconnect };
}

describe("Viewer reconnect (#1264)", () => {
  it.each(["resolves", "rejects"])(
    "keeps the live engine when a pending save %s after reconnect",
    async (result) => {
      const { host, runtime, engine, saveDocument, dispose, onError, disconnect, reconnect } =
        mountedPdf(true);
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      saveDocument.mockImplementationOnce(async () => {
        await pending;
        if (result === "rejects") throw new Error("Late save failure");
        return new Uint8Array([2]);
      });
      disconnect();
      await vi.waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
      expect(dispose).not.toHaveBeenCalled();
      reconnect();
      finish();
      // Drain the save continuation and its cleanup before checking for late events.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(host.getEngine()).toBe(engine);
      expect(runtime.setupObserver).toHaveBeenCalledWith(true);
      expect(runtime.initEngine).not.toHaveBeenCalled();
      expect(runtime.disposedWithDoc).toBe(false);
      expect(runtime.reconnect).toBeUndefined();
      expect(host.loadDocument).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
      expect(runtime.emitClosed).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it("restores the captured bytes and viewport when the original src is unchanged", async () => {
    const { host, runtime, engine, disconnect, reconnect, onError } = mountedPdf(true);
    disconnect();
    await vi.waitFor(() => expect(runtime.emitClosed).toHaveBeenCalledTimes(1));
    reconnect();
    await vi.waitFor(() => expect(host.goToPage).toHaveBeenCalledWith(2));
    expect(host.loadDocument).toHaveBeenCalledTimes(1);
    const source = host.loadDocument.mock.calls[0][0];
    expect(source).toBeInstanceOf(File);
    expect(new Uint8Array(await (source as File).arrayBuffer())).toEqual(new Uint8Array([1]));
    expect(engine.setZoom).toHaveBeenCalledWith(1.5);
    expect(engine.rotateClockwise).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("prefers a new src over the saved PDF and its previous viewport", async () => {
    const { host, runtime, engine, saveDocument, disconnect, reconnect } = mountedPdf(true);
    disconnect();
    await vi.waitFor(() => expect(runtime.emitClosed).toHaveBeenCalledTimes(1));
    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(saveDocument.mock.calls[0][0]?.allowBreakingSignatures).toBeUndefined();
    host.src = "/replacement.pdf";
    reconnect();
    await vi.waitFor(() => expect(host.loadDocument).toHaveBeenCalledTimes(1));
    expect(host.loadDocument.mock.calls[0][0]).toBe(host.src);
    expect(host.goToPage).not.toHaveBeenCalled();
    expect(engine.setZoom).not.toHaveBeenCalled();
    expect(engine.rotateClockwise).not.toHaveBeenCalled();
  });

  it("does not retry a signed PDF save with permission to break signatures", async () => {
    const { runtime, saveDocument, disconnect, reconnect, onError } = mountedPdf(true);
    saveDocument.mockRejectedValueOnce(
      new VellumError("PAGE_OPERATION_FAILED", "Saving requires allowBreakingSignatures", {
        details: { requiresAllowBreakingSignatures: "true" },
      }),
    );
    disconnect();
    await vi.waitFor(() => expect(runtime.emitClosed).toHaveBeenCalledTimes(1));
    reconnect();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0][0].detail).toMatchObject({
      code: "PAGE_OPERATION_FAILED",
      message: expect.stringMatching(/\S/),
    });
    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(saveDocument.mock.calls[0][0]?.allowBreakingSignatures).toBeUndefined();
  });

  it("disposes a clean PDF without serializing it", async () => {
    const { runtime, dispose, saveDocument, disconnect, onError } = mountedPdf(false);
    disconnect();
    await vi.waitFor(() => expect(runtime.emitClosed).toHaveBeenCalledTimes(1));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(saveDocument).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
