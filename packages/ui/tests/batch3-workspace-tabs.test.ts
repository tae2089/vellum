import { describe, expect, it, vi } from "vitest";
import { VellumWorkspaceElement } from "../src/components/vellum-workspace.js";
import { WorkspaceState } from "../src/controllers/workspace-state.js";

describe("Batch 3: Workspace tab IDs & unsaved edits preservation", () => {
  it("#445 generates non-colliding tab IDs when initial tabs have numeric gaps", () => {
    const ws = new WorkspaceState([
      { id: "tab-1", title: "A", src: "" },
      { id: "tab-3", title: "B", src: "" },
    ]);
    const added = ws.addTab("C");
    expect(added.id).toBe("tab-4");
    expect(new Set(ws.tabs.map((t) => t.id)).size).toBe(3);

    const added2 = ws.addTab("D");
    expect(added2.id).toBe("tab-5");
    expect(ws.closeTab("tab-4")).toBe(true);
    expect(ws.tabs.map((t) => t.id)).toEqual(["tab-1", "tab-3", "tab-5"]);
  });

  it("#417 snapshots edited PDF bytes via saveDocument() for both File and src tabs", async () => {
    const el = new VellumWorkspaceElement();
    Object.defineProperty(el, "updateComplete", {
      value: Promise.resolve(true),
      configurable: true,
    });
    vi.spyOn(el, "requestUpdate").mockImplementation(() => {});
    const editedBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x31]);
    const originalFile = new File([new Uint8Array([1, 2, 3])], "orig.pdf", {
      type: "application/pdf",
    });

    const document = { mimeType: "application/pdf" };
    let request = 1;
    let source: unknown = originalFile;
    const loadDocument = vi.fn(async (src: unknown) => {
      request++;
      source = src;
    });
    const clearDocument = vi.fn(() => {
      request++;
      source = null;
    });
    const mockViewer = {
      getLoadEpoch: () => request,
      getEngine: () => ({
        getState: () => ({ loaded: source !== null, document: source ? document : null }),
      }),
      getLastLoadedSource: () => source,
      saveDocument: vi.fn(async () => editedBytes),
      loadDocument,
      clearDocument,
    };

    vi.spyOn(el, "getViewerElement").mockReturnValue(mockViewer as never);

    const flush = () => new Promise((r) => setTimeout(r, 0));

    // 1) File-opened tab
    const firstId = el.getActiveTabId();
    el["onPrimaryLoad"]({ currentTarget: mockViewer } as unknown as Event);
    const second = el.addTab("Tab 2");
    expect(mockViewer.saveDocument).toHaveBeenCalledTimes(1);
    el.selectTab(firstId);
    await flush();
    expect(loadDocument).toHaveBeenCalledTimes(1);
    const restoredFile = (loadDocument.mock.calls[0] as unknown as [File])[0];
    expect(restoredFile).toBeInstanceOf(File);
    expect(new Uint8Array(await restoredFile.arrayBuffer())).toEqual(editedBytes);

    // 2) src-opened tab (leaving firstId -> srcTab: call #2; leaving srcTab -> second: call #3; unloaded `second` is skipped per #523)
    const srcTab = el.addTab("URL Doc", "/samples/doc.pdf");
    el.selectTab(srcTab.id);
    await flush();
    el.selectTab(second.id);
    await flush();
    expect(mockViewer.saveDocument).toHaveBeenCalledTimes(3);
    el.selectTab(srcTab.id);
    await flush();
    expect(loadDocument).toHaveBeenCalledTimes(3);
    const lastCall = (loadDocument.mock.calls.at(-1) as unknown as [File])[0];
    expect(lastCall).toBeInstanceOf(File);
    expect(new Uint8Array(await lastCall.arrayBuffer())).toEqual(editedBytes);
  });
});
