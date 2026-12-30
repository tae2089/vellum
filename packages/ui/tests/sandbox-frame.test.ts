import {
  formatErrorMessage,
  SANDBOX_PROTOCOL_VERSION,
  type SandboxFrameToHostMessage,
} from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as printing from "../src/controllers/print-controller.js";
import { installSandboxFrame } from "../src/sandbox-frame.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

const hostOrigin = "https://host.example.test";
const frameOrigin = "https://frame.example.test";
const envelope = { version: SANDBOX_PROTOCOL_VERSION, channel: "vellum-sandbox" };
const load = (requestId: string) => ({
  type: "load-document",
  requestId,
  fileName: "sample.pdf",
  mimeType: "application/pdf",
  bytes: new ArrayBuffer(8),
});
const save = { type: "save-document", requestId: "save" };
const print = { type: "print-request", requestId: "print" };
const error = (requestId: string) => ({
  ...envelope,
  type: "error",
  requestId,
  message: formatErrorMessage("SANDBOX_REQUEST_FAILED", "ko"),
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function fixture() {
  const replies: SandboxFrameToHostMessage[] = [];
  const parent = {
    postMessage: vi.fn(
      (response: SandboxFrameToHostMessage, target: string, transfer: Transferable[]) => {
        expect(target).toBe(hostOrigin);
        replies.push(structuredClone(response, { transfer }));
      },
    ),
  };
  const frame = Object.assign(new EventTarget(), { parent, origin: frameOrigin });
  const doc = {
    title: "Embedded metadata",
    pageCount: 2,
    mimeType: "application/pdf",
    permissions: { print: true },
  };
  let current: File | undefined;
  let generation = 0;
  let epoch = 0;
  const engine = {
    getState: () => ({ loaded: Boolean(current), document: doc, loading: false }),
    getDocumentGeneration: () => generation,
    getEditRevision: vi.fn(() => 0),
    getPendingEdits: vi.fn((): Promise<void> | null => null),
    listAnnotations: vi.fn(async (): Promise<unknown[]> => []),
  };
  const bytes = new Uint8Array([0, 11, 22, 33]);
  const viewer = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: frame },
    isConnected: true,
    locale: "ko",
    genericPrintTitle: true,
    respectPermissions: true,
    getEngine: () => engine,
    getLoadEpoch: () => epoch,
    getLastLoadedSource: () => current,
    loadDocument: vi.fn(async (file: File) => {
      epoch++;
      current = file;
      generation++;
    }),
    saveDocument: vi.fn(async () => bytes.subarray(1, 3)),
  });
  const printDocument = vi.spyOn(printing, "printDocumentHighDpi").mockResolvedValue(2);
  const install = (origin = hostOrigin) =>
    installSandboxFrame(viewer as unknown as VellumViewerElement, origin);
  function send(payload: object, origin = hostOrigin, source: object = parent) {
    frame.dispatchEvent(
      Object.assign(new Event("message"), { origin, source, data: { ...envelope, ...payload } }),
    );
  }
  const wait = (count: number) =>
    vi.waitFor(() => expect(replies).toHaveLength(count), { interval: 1 });
  return { viewer, engine, doc, printDocument, install, send, replies, wait, bytes };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v1 sandbox frame (#1155, #1166)", () => {
  it("requires a separate HTTP(S) origin and accepts only valid requests from its parent", async () => {
    const { install, send, replies, viewer, wait } = fixture();
    for (const origin of [frameOrigin, "*", "file:///sample", `${hostOrigin}/page`]) {
      expect(() => install(origin)).toThrow(
        expect.objectContaining({ code: "SANDBOX_CONFIGURATION" }),
      );
    }
    const dispose = install();
    expect(() => install()).toThrow(expect.objectContaining({ code: "SANDBOX_CONFIGURATION" }));
    send(load("other"), "https://other.example.test");
    send(load("sibling"), hostOrigin, {});
    send({ ...load("unsupported"), version: 2 });
    send(load("first"));
    await wait(2);
    expect(viewer.loadDocument).toHaveBeenCalledOnce();
    expect(replies).toEqual([
      { ...envelope, type: "ready" },
      {
        ...envelope,
        type: "document-loaded",
        requestId: "first",
        title: "sample.pdf",
        pageCount: 2,
      },
    ]);
    dispose();
  });

  it("serializes exports after opening and transfers only a copy of the saved slice", async () => {
    const { install, send, viewer, engine, replies, printDocument, bytes, wait } = fixture();
    const pending = gate();
    const open = viewer.loadDocument.getMockImplementation();
    viewer.loadDocument.mockImplementationOnce(async (file) => {
      const loading = open?.(file);
      await pending.promise;
      await loading;
    });
    const dispose = install();
    send(load("first"));
    send(save);
    send(print);
    send({ ...save, requestId: "next", scrubMetadata: false });
    expect(viewer.saveDocument).not.toHaveBeenCalled();
    expect(printDocument).not.toHaveBeenCalled();
    pending.release();
    await wait(4);
    expect(replies.map((reply) => reply.type)).toEqual([
      "ready",
      "document-loaded",
      "document-saved",
      "document-saved",
    ]);
    expect(viewer.saveDocument.mock.calls).toEqual([[], []]);
    expect(printDocument).toHaveBeenCalledExactlyOnceWith(engine, {
      genericPrintTitle: true,
      locale: "ko",
    });
    const saved = replies[2];
    if (saved.type !== "document-saved") throw new Error("Expected a save response");
    expect(saved.requestId).toBe("save");
    expect([...new Uint8Array(saved.bytes)]).toEqual([11, 22]);
    expect([...bytes]).toEqual([0, 11, 22, 33]);
    dispose();
  });

  it("rejects a legacy request for metadata removal without saving, then accepts a normal save", async () => {
    const { install, send, viewer, engine, replies, wait } = fixture();
    const dispose = install();
    send(load("first"));
    send({ ...save, scrubMetadata: true });
    await wait(3);
    expect(replies[2]).toEqual(error("save"));
    expect(engine.listAnnotations).not.toHaveBeenCalled();
    expect(viewer.saveDocument).not.toHaveBeenCalled();
    send({ ...save, requestId: "retry" });
    await wait(4);
    expect(replies[3]).toMatchObject({ type: "document-saved", requestId: "retry" });
    expect(viewer.saveDocument).toHaveBeenCalledExactlyOnceWith();
    dispose();
  });

  it.each(["viewer-error", "no document-load", "reject"])(
    "blocks the previous document after %s",
    async (mode) => {
      const { install, send, replies, viewer, printDocument, wait } = fixture();
      const dispose = install();
      send(load("first"));
      await wait(2);
      const open = viewer.loadDocument.getMockImplementation();
      viewer.loadDocument.mockImplementationOnce(async (file) => {
        if (mode === "reject") throw new Error("Untrusted data");
        if (mode === "viewer-error") {
          await open?.(file);
          viewer.dispatchEvent(new Event("viewer-error"));
        }
      });
      send(load("second"));
      send(save);
      send(print);
      await wait(5);
      expect(replies.slice(2)).toEqual([error("second"), error("save"), error("print")]);
      expect(viewer.saveDocument).not.toHaveBeenCalled();
      expect(printDocument).not.toHaveBeenCalled();
      dispose();
    },
  );

  it("reports a failed save without its exception and accepts the next request", async () => {
    const { install, send, replies, viewer, engine, wait } = fixture();
    viewer.saveDocument.mockRejectedValueOnce(new Error("Untrusted data"));
    engine.listAnnotations.mockResolvedValue([{ kind: { type: "text" } }]);
    const dispose = install();
    send(load("first"));
    send(save);
    send({ ...save, requestId: "retry" });
    await wait(4);
    expect(replies[2]).toEqual(error("save"));
    expect(replies[3]).toMatchObject({ type: "document-saved", requestId: "retry" });
    expect(viewer.saveDocument).toHaveBeenCalledWith({ includeAnnotations: true });
    dispose();
  });

  it("checks pending marks after edits settle and respects print permissions", async () => {
    const { install, send, engine, viewer, printDocument, doc, replies, wait } = fixture();
    const edits = gate();
    engine.getPendingEdits.mockReturnValueOnce(edits.promise);
    const dispose = install();
    send(load("first"));
    send(save);
    send(print);
    await wait(2);
    expect(engine.listAnnotations).not.toHaveBeenCalled();
    engine.listAnnotations.mockResolvedValue([{ kind: { type: "redact", applied: false } }]);
    edits.release();
    await wait(4);
    engine.listAnnotations.mockResolvedValue([]);
    doc.permissions.print = false;
    send({ ...print, requestId: "denied" });
    await wait(5);
    expect(replies.slice(2)).toEqual([error("save"), error("print"), error("denied")]);
    expect(viewer.saveDocument).not.toHaveBeenCalled();
    expect(printDocument).not.toHaveBeenCalled();
    dispose();
  });

  it("never sends a late save or exports a document opened directly inside the frame", async () => {
    const { install, send, viewer, replies, printDocument, wait } = fixture();
    const pending = gate();
    viewer.saveDocument.mockImplementationOnce(async () => {
      await pending.promise;
      return new Uint8Array([1]);
    });
    const dispose = install();
    send(load("first"));
    send(save);
    await vi.waitFor(() => expect(viewer.saveDocument).toHaveBeenCalledOnce(), { interval: 1 });
    await viewer.loadDocument(new File([], "local.pdf"));
    send(print);
    send({ ...save, requestId: "next" });
    pending.release();
    await wait(5);
    expect(replies.slice(2)).toEqual([error("save"), error("print"), error("next")]);
    expect(viewer.saveDocument).toHaveBeenCalledOnce();
    expect(printDocument).not.toHaveBeenCalled();
    dispose();
  });

  it("drops an in-flight save and queued print when disposed", async () => {
    const { install, send, replies, viewer, printDocument, wait } = fixture();
    const pending = gate();
    viewer.saveDocument.mockImplementationOnce(async () => {
      await pending.promise;
      return new Uint8Array([1]);
    });
    const dispose = install();
    send(load("first"));
    send(save);
    send(print);
    await vi.waitFor(() => expect(viewer.saveDocument).toHaveBeenCalledOnce(), { interval: 1 });
    dispose();
    dispose();
    send(load("late"));
    pending.release();
    await viewer.saveDocument.mock.results[0].value;
    await wait(2);
    expect(replies.map((reply) => reply.type)).toEqual(["ready", "document-loaded"]);
    expect(viewer.loadDocument).toHaveBeenCalledOnce();
    expect(printDocument).not.toHaveBeenCalled();
  });
});
