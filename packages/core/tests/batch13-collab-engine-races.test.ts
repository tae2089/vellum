import { describe, expect, it, vi } from "vitest";
import { AnnotationCollabBridge, type AnnotationSyncEvent } from "../src/collaboration.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

function makeDoc(title: string, pageCount = 2): DocumentInfo {
  return {
    title,
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      pageIndex: i,
      width: 600,
      height: 800,
      rotation: 0 as const,
    })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Batch 13 core races: collab dispose, engine microtask guard, failed open preserve", () => {
  it("#524 cancels pending broadcast and onRemoteApplied after dispose()", async () => {
    const importWait = deferred<number>();
    let currentXfdf = "<xfdf>A</xfdf>";
    let receiveHandler: ((e: AnnotationSyncEvent) => void) | null = null;
    const sent: AnnotationSyncEvent[] = [];
    const onRemoteApplied = vi.fn();

    const bridge = new AnnotationCollabBridge(
      {
        exportXfdf: async () => currentXfdf,
        importXfdf: async () => importWait.promise,
      },
      {
        send: (e) => sent.push(e),
        onReceive: (fn) => {
          receiveHandler = fn;
          return () => {
            receiveHandler = null;
          };
        },
      },
      { author: "alice", onRemoteApplied },
    );

    const remoteTask = bridge.applyRemote({
      type: "add",
      annotationId: "r1",
      xfdf: "<xfdf>remote</xfdf>",
      author: "bob",
      timestamp: new Date().toISOString(),
    });
    await bridge.broadcast("add", "a1");
    bridge.dispose();
    currentXfdf = "<xfdf>B</xfdf>";
    importWait.resolve(1);
    await remoteTask;

    expect(receiveHandler).toBeNull();
    expect(onRemoteApplied).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("#524 control: flushes pending broadcast once when still active", async () => {
    const importWait = deferred<number>();
    const sent: AnnotationSyncEvent[] = [];
    const onRemoteApplied = vi.fn();

    const bridge = new AnnotationCollabBridge(
      {
        exportXfdf: async () => "<xfdf>A</xfdf>",
        importXfdf: async () => importWait.promise,
      },
      {
        send: (e) => sent.push(e),
        onReceive: () => () => {},
      },
      { author: "alice", onRemoteApplied },
    );

    const remoteTask = bridge.applyRemote({
      type: "add",
      xfdf: "<xfdf>remote</xfdf>",
      author: "bob",
      timestamp: new Date().toISOString(),
    });
    await bridge.broadcast("add", "a1");
    importWait.resolve(1);
    await remoteTask;

    expect(onRemoteApplied).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.annotationId).toBe("a1");
    expect(sent[0]?.xfdf).toBe("<xfdf>A</xfdf>");
    bridge.dispose();
  });

  it("#525 keeps document=null when engine.clear() runs in microtask after deletePage resolves", async () => {
    const delWait = deferred<DocumentInfo>();
    const adapter: DocumentAdapter = {
      id: "mock",
      name: "Mock",
      canHandle: () => true,
      load: async () => makeDoc("A", 2),
      renderPage: async () => {},
      dispose: () => {},
      deletePage: () => delWait.promise,
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1, 2, 3]), { fileName: "a.pdf" });
    expect(engine.getState().document?.pageCount).toBe(2);

    const job = engine.deletePage(0);
    delWait.resolve(makeDoc("A", 1));
    queueMicrotask(() => engine.clear());

    await expect(job).rejects.toThrow(/discarded/i);
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().document).toBeNull();
  });

  it("#525 control: deletePage updates document and marks engine dirty when not cleared", async () => {
    const adapter: DocumentAdapter = {
      id: "mock",
      name: "Mock",
      canHandle: () => true,
      load: async () => makeDoc("A", 2),
      renderPage: async () => {},
      dispose: () => {},
      deletePage: async () => makeDoc("A", 1),
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1, 2, 3]), { fileName: "a.pdf" });
    expect(engine.isDocumentDirty()).toBe(false);

    await engine.deletePage(0);
    expect(engine.getState().document?.pageCount).toBe(1);
    expect(engine.isDocumentDirty()).toBe(true);
  });

  it("#608 preserves previous loaded document when a subsequent open fails with INVALID_PASSWORD", async () => {
    const docA = makeDoc("A", 2);
    const adapter: DocumentAdapter = {
      id: "mock",
      name: "Mock",
      canHandle: () => true,
      load: async (_source) => {
        if (nextShouldThrowPassword) {
          throw new VellumError("INVALID_PASSWORD", "PDF document requires a valid password.");
        }
        return docA;
      },
      renderPage: async () => {},
      dispose: vi.fn(),
    };
    let nextShouldThrowPassword = false;
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1]), { fileName: "a.pdf" });
    engine.setCurrentPage(2);

    nextShouldThrowPassword = true;
    await expect(engine.load(new Uint8Array([2]), { fileName: "secret.pdf" })).rejects.toThrow(
      /password/i,
    );
    expect(engine.getState().loaded).toBe(true);
    expect(engine.getState().document?.title).toBe("A");
    expect(engine.getState().currentPage).toBe(2);
    expect(engine.getState().error).toBeNull();
    expect(engine.getState().errorCode).toBeNull();
    expect(adapter.dispose).not.toHaveBeenCalled();
  });

  it("#608 sets INVALID_PASSWORD when no prior document is open, and clear() restores clean empty state", async () => {
    const adapter: DocumentAdapter = {
      id: "mock",
      name: "Mock",
      canHandle: () => true,
      load: async () => {
        throw new VellumError("INVALID_PASSWORD", "PDF document requires a valid password.");
      },
      renderPage: async () => {},
      dispose: vi.fn(),
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await expect(engine.load(new Uint8Array([2]), { fileName: "secret.pdf" })).rejects.toThrow(
      /password/i,
    );
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().errorCode).toBe("INVALID_PASSWORD");

    engine.clear();
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().error).toBeNull();
    expect(engine.getState().errorCode).toBeNull();
  });
});
