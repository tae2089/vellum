import { type Annotation, VellumError } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import type { WorkspacePane } from "../src/controllers/workspace-pane.js";
import { type WorkspaceChange, WorkspaceReset } from "../src/controllers/workspace-reset.js";
import { WorkspaceState } from "../src/controllers/workspace-state.js";
import {
  captureTabSnapshot,
  type WorkspaceTabSnapshot,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

function setup() {
  const ws = new WorkspaceState();
  const sources = new Map<string, WorkspaceTabSnapshot>();
  const source = new Uint8Array([12, 34, 56]);
  const doc = { mimeType: "application/pdf" };
  const state = { revision: 0, dirty: false, pending: false, loading: false, epoch: 1 };
  const engine = {
    getEditRevision: () => state.revision,
    getPendingEdits: () => (state.pending ? Promise.resolve() : null),
    isDocumentDirty: () => state.dirty,
    getState: () => ({ loaded: true, loading: state.loading, document: doc }),
    listAnnotations: vi.fn(async () => [{ id: "current" }]),
  };
  const saveDocument = vi.fn(async () => new Uint8Array([7, 8, 9]));
  const viewer = {
    getEngine: () => engine,
    getLoadEpoch: () => state.epoch,
    getLastLoadedSource: () => source,
    saveDocument,
  } as unknown as VellumViewerElement;
  const primary = { saving: null, owns: () => true, hasUnsavedChanges: () => state.revision !== 0 };
  const secondary = { saving: null, owns: () => false, hasUnsavedChanges: () => false };
  const reset = new WorkspaceReset(
    ws,
    {
      primary: primary as unknown as WorkspacePane,
      secondary: secondary as unknown as WorkspacePane,
    },
    (name) => (name === "primary" ? viewer : null),
    sources,
  );
  const clear = vi.fn(() => {
    ws.reset();
    sources.clear();
  });
  return { source, sources, ws, state, saveDocument, engine, reset, clear, viewer };
}

describe("Workspace reset (#1189)", () => {
  it("allocates fresh tab ids, invalidates old handles and leaves other instances alone", async () => {
    const { ws, reset, clear } = setup();
    const other = new WorkspaceState();
    other.addTab("untouched");
    ws.addTab("demo");
    ws.setSplitMode(true);
    const ids = ws.tabs.map((t) => t.id);
    for (let n = 0; n < 3; n++) {
      expect(await reset.run({}, clear)).toBe(true);
      expect(ws.tabs).toEqual([{ id: ws.activeTabId, title: "Document 1", src: "" }]);
      expect(ws.secondaryTabId).toBe(ws.activeTabId);
      expect(ws.splitMode).toBe(false);
      for (const id of ids) expect(ws.selectTab(id)).toBe(false);
      ids.push(ws.activeTabId);
    }
    expect(other.tabs.map((t) => t.title)).toEqual(["Document 1", "untouched"]);
  });

  it("does not implicitly serialize, approve or discard edits", async () => {
    const { state, reset, clear, saveDocument, engine } = setup();
    state.dirty = true;
    expect(await reset.run({}, clear)).toBe(false);
    expect(clear).not.toHaveBeenCalled();
    expect(await reset.run({ discardChanges: true }, clear)).toBe(true);
    expect(clear).toHaveBeenCalledOnce();
    expect(saveDocument).not.toHaveBeenCalled();
    expect(engine.listAnnotations).not.toHaveBeenCalled();
  });

  it("passes copied source bytes and annotations but no passwords, including inactive entries", async () => {
    const { state, ws, reset, sources, clear, source } = setup();
    const inactive = ws.activeTabId;
    ws.addTab("second");
    state.revision++;
    const snapshot = {
      source: source.buffer,
      password: "synthetic",
      modified: true,
      annotations: [{ id: "stored" } as Annotation],
    };
    sources.set(inactive, snapshot);
    const save = vi.fn(async (changes: readonly WorkspaceChange[]) => {
      expect(changes.map((c) => [c.pane, c.annotations[0]?.id])).toEqual([
        ["primary", "current"],
        ["inactive", "stored"],
      ]);
      for (const entry of changes) {
        expect(entry).not.toHaveProperty("password");
        entry.annotations[0].id = "host changed the copy";
        if (entry.source instanceof Uint8Array) entry.source.fill(0);
        if (entry.source instanceof ArrayBuffer) new Uint8Array(entry.source).fill(1);
      }
      return true;
    });
    expect(await reset.run({ save }, clear)).toBe(true);
    expect(save).toHaveBeenCalledOnce();
    expect(Array.from(source)).toEqual([12, 34, 56]);
    expect(snapshot.annotations[0].id).toBe("stored");
    expect(clear).toHaveBeenCalledOnce();
  });

  it.each(["decline", "reject", "revision", "loading", "request", "tabs", "pending"])(
    "preserves changes on %s during host save",
    async (reason) => {
      const { state, ws, reset, clear } = setup();
      state.revision++;
      const save = vi.fn(async () => {
        if (reason === "reject") throw new Error("storage unavailable");
        if (reason === "revision") state.revision++;
        if (reason === "loading") state.loading = true;
        if (reason === "request") state.epoch++;
        if (reason === "tabs") ws.addTab("extra");
        if (reason === "pending") state.pending = true;
        return reason !== "decline";
      });
      expect(await reset.run({ save }, clear)).toBe(false);
      expect(save).toHaveBeenCalledOnce();
      expect(clear).not.toHaveBeenCalled();
      expect(reset.hasUnsavedChanges()).toBe(true);
    },
  );

  it("does not bypass normal PDF save errors or make partial exports", async () => {
    const { state, reset, clear, saveDocument } = setup();
    state.dirty = true;
    saveDocument.mockRejectedValueOnce(
      new VellumError("PAGE_OPERATION_FAILED", "allowBreakingSignatures", {
        details: { requiresAllowBreakingSignatures: "true" },
      }),
    );
    const save = vi.fn(() => true);
    expect(await reset.run({ save }, clear)).toBe(false);
    expect(saveDocument).toHaveBeenCalledExactlyOnceWith();
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("keeps internal signed PDF recovery bytes out of host exports across switches", async () => {
    const { viewer, saveDocument, state, ws, reset, sources, clear } = setup();
    state.dirty = true;
    saveDocument.mockRejectedValueOnce(
      new VellumError("PAGE_OPERATION_FAILED", "allowBreakingSignatures", {
        details: { requiresAllowBreakingSignatures: "true" },
      }),
    );
    const first = await captureTabSnapshot(viewer, null, "signed.pdf");
    expect(saveDocument).toHaveBeenLastCalledWith({ allowBreakingSignatures: true });
    state.dirty = false;
    const copy = await captureTabSnapshot(viewer, first.source, "signed.pdf");
    expect(copy.source).toBeInstanceOf(File);
    const save = vi.fn(() => true);
    sources.set(ws.activeTabId, { ...copy, modified: true });
    ws.addTab("next");
    expect(await reset.run({ save }, clear)).toBe(false);
    sources.clear();
    viewer.getLastLoadedSource = () => copy.source;
    state.revision++;
    expect(await reset.run({ save }, clear)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("blocks a pending edit and an incomplete inactive snapshot", async () => {
    const { state, ws, reset, clear, sources } = setup();
    state.pending = true;
    const save = vi.fn(() => true);
    expect(await reset.run({}, clear)).toBe(false);
    expect(await reset.run({ save }, clear)).toBe(false);
    state.pending = false;
    sources.set(ws.activeTabId, {
      modified: true,
      source: null,
      annotations: [],
      incomplete: true,
    });
    ws.addTab("next");
    expect(await reset.run({ save }, clear)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});
