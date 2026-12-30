import { VellumError } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { createViewerShellActions } from "../src/controllers/viewer-actions.js";
import { WorkspacePane } from "../src/controllers/workspace-pane.js";
import { captureTabSnapshot } from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

describe("Batch 27 — Workspace failed tab isolation & signed PDF save/switch (#654, #655)", () => {
  it("#654 clears previous viewer document and avoids binding it to a failed tab", async () => {
    const pane = new WorkspacePane("tab-1");
    const clearDocument = vi.fn();
    let docLoaded = true;
    const loadDocument = vi.fn(async () => {
      docLoaded = false;
      throw new Error("404 Not Found");
    });
    const viewer = {
      clearDocument,
      loadDocument,
      getEngine: () => ({ getState: () => ({ loaded: docLoaded }) }),
      getLoadEpoch: () => 0,
      getLastLoadedSource: () => "/first.pdf",
    } as unknown as VellumViewerElement;

    pane.onLoad(viewer, "tab-1");
    expect(pane.owns(viewer, "tab-1")).toBe(true);
    const tab = { id: "tab-2", title: "Missing.pdf", src: "/missing.pdf" };
    const current = pane.select(tab.id, viewer);
    await pane.restore(viewer, null, tab, tab.id, new Map(), current, true);
    expect(clearDocument).toHaveBeenCalledTimes(1);
    expect(loadDocument).toHaveBeenCalledWith("/missing.pdf");
    expect(pane.owns(viewer, tab.id)).toBe(false);
  });

  it("#655 prompts before breaking signatures on save and preserves dirty signed bytes in tab snapshots", async () => {
    const saveDocument = vi
      .fn()
      .mockRejectedValueOnce(
        new VellumError("PAGE_OPERATION_FAILED", "Pass allowBreakingSignatures: true to proceed.", {
          details: { requiresAllowBreakingSignatures: "true" },
        }),
      )
      .mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4]));
    const origWindow = globalThis.window;
    const confirmMock = vi.fn(() => true);
    globalThis.window = { confirm: confirmMock } as unknown as Window & typeof globalThis;

    try {
      const actions = createViewerShellActions({
        host: Object.assign(new EventTarget(), { locale: "ko" }),
        renderRoot: () => document.createElement("div"),
        getEngine: () => ({}) as never,
        getViewerState: () => ({ document: { title: "signed.pdf" } }) as never,
        getUi: () => ({ sidebarOpen: false, searchOpen: false, theme: "light" }),
        patch: () => {},
        requestUpdate: () => {},
        loadDocument: async () => {},
        mergeDocument: async () => {},
        saveDocument,
        goToPage: () => {},
        runPageMutation: async () => {},
        triggerRerender: () => {},
        emitError: () => {},
        annotations: { annotations: [], permissions: {} } as never,
        search: {} as never,
        renderer: {} as never,
      } as never);

      actions.savePdf();
      await new Promise((r) => setTimeout(r, 20));
      expect(confirmMock).toHaveBeenCalledTimes(1);
      expect(confirmMock.mock.calls[0]?.[0]).toContain("전자서명");
      expect(saveDocument).toHaveBeenLastCalledWith({ allowBreakingSignatures: true });

      // Workspace tab snapshot must retry with allowBreakingSignatures: true to keep dirty edits (#655)
      const snapSave = vi
        .fn()
        .mockRejectedValueOnce(
          new VellumError(
            "PAGE_OPERATION_FAILED",
            "Pass allowBreakingSignatures: true to proceed.",
            {
              details: { requiresAllowBreakingSignatures: "true" },
            },
          ),
        )
        .mockResolvedValueOnce(new Uint8Array([9, 8, 7]));
      const viewer = {
        getEngine: () => ({
          getState: () => ({
            loaded: true,
            currentPage: 1,
            zoom: 1,
            rotation: 0,
            document: { mimeType: "application/pdf" },
          }),
          isDocumentDirty: () => true,
          listAnnotations: async () => [],
        }),
        getLastLoadedOptions: () => undefined,
        saveDocument: snapSave,
      } as unknown as VellumViewerElement;

      const snap = await captureTabSnapshot(viewer, null, "signed.pdf");
      expect(snapSave).toHaveBeenLastCalledWith({ allowBreakingSignatures: true });
      expect(snap.source).toBeInstanceOf(File);
      expect((snap.source as File).size).toBe(3);
    } finally {
      globalThis.window = origWindow;
    }
  });
});
