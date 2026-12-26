import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo, SaveDocumentOptions } from "../src/types.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// The custom adapter deliberately reuses both its instance and the metadata object.
const info: DocumentInfo = {
  title: "fixture.pdf",
  mimeType: "application/pdf",
  pageCount: 1,
  pages: [{ pageIndex: 0, width: 100, height: 200, rotation: 0 }],
  outline: [],
};
const oldBytes = new Uint8Array([1]);
const newBytes = new Uint8Array([2]);
const options = { includeAnnotations: true, flatten: true };

async function fixture(boundary: "engine" | "adapter") {
  const opened = deferred<void>();
  const replacement = deferred<DocumentInfo>();
  const delayed = deferred<Uint8Array>();
  const load = vi
    .fn(async () => info)
    .mockResolvedValueOnce(info)
    .mockImplementationOnce(() => {
      opened.resolve();
      return replacement.promise;
    });
  const save = vi
    .fn(async (_options?: SaveDocumentOptions) => newBytes)
    .mockReturnValueOnce(delayed.promise);
  const adapter: DocumentAdapter = {
    id: "save-fixture",
    canHandle: () => true,
    load,
    saveDocument: save,
    renderPage: vi.fn(),
    dispose: vi.fn(),
  };
  const engine = new VellumEngine({ adapters: [adapter] });
  const pdf = new PdfWasmDocumentAdapter();
  if (boundary === "adapter") {
    vi.spyOn(PdfWorkerClient.prototype, "init").mockResolvedValue("ready");
    vi.spyOn(PdfWorkerClient.prototype, "open").mockImplementation(load);
    vi.spyOn(PdfWorkerClient.prototype, "saveDocument").mockImplementation(save);
  }
  const open = (bytes: Uint8Array) =>
    boundary === "engine"
      ? engine.load(bytes)
      : pdf.load({ bytes, fileName: info.title, mimeType: info.mimeType }, {});
  const target = boundary === "engine" ? engine : pdf;
  await open(oldBytes);
  return {
    engine,
    target,
    delayed,
    save,
    async replace() {
      const opening = open(newBytes);
      await opened.promise;
      return {
        async commit() {
          replacement.resolve(info);
          await expect(opening).resolves.toBe(info);
        },
        async fail() {
          const error = new VellumError("DOCUMENT_OPEN_FAILED", "Replacement unavailable");
          replacement.reject(error);
          await expect(opening).rejects.toBe(error);
        },
      };
    },
  };
}

async function expectDiscarded(result: Promise<Uint8Array>) {
  await expect(result).rejects.toBeInstanceOf(VellumError);
  await expect(result).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
}

describe.each(["engine", "adapter"] as const)("%s save lifetime (#1532)", (boundary) => {
  it.each(["success", "failure"])(
    "discards late %s once a replacement commits",
    async (outcome) => {
      const { target, delayed, replace, save } = await fixture(boundary);
      const saving = target.saveDocument(options);
      expect(save).toHaveBeenCalledExactlyOnceWith(options);
      const opening = await replace();
      await opening.commit();
      await expect(target.saveDocument()).resolves.toBe(newBytes);
      if (outcome === "success") delayed.resolve(oldBytes);
      else delayed.reject(new Error("Previous worker disposed"));
      await expectDiscarded(saving);
      expect(save).toHaveBeenCalledTimes(2);
      target.dispose();
    },
  );

  it("binds a save requested during a replacement to the original document", async () => {
    const { target, delayed, replace } = await fixture(boundary);
    const opening = await replace();
    const saving = target.saveDocument();
    await opening.commit();
    delayed.resolve(oldBytes);
    await expectDiscarded(saving);
    target.dispose();
  });

  it("keeps an outstanding save valid if the replacement fails", async () => {
    const { target, delayed, replace } = await fixture(boundary);
    const saving = target.saveDocument(options);
    const opening = await replace();
    await opening.fail();
    delayed.resolve(oldBytes);
    await expect(saving).resolves.toBe(oldBytes);
    target.dispose();
  });

  it("preserves the original save error while the same document is active", async () => {
    const { target, delayed, replace } = await fixture(boundary);
    const opening = await replace();
    const saving = target.saveDocument();
    const error = new Error("Save unavailable");
    delayed.reject(error);
    await expect(saving).rejects.toBe(error);
    await opening.fail();
    target.dispose();
  });

  it("discards delayed bytes after disposal and rejects new saves as unloaded", async () => {
    const { target, delayed } = await fixture(boundary);
    const saving = target.saveDocument();
    target.dispose();
    delayed.resolve(oldBytes);
    await expectDiscarded(saving);
    await expect(target.saveDocument()).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
  });
});

it("does not count a save as an edit or invalidate it on zoom or rotation", async () => {
  const { engine, delayed } = await fixture("engine");
  const revision = engine.getEditRevision();
  const saving = engine.saveDocument();
  expect(engine.getPendingEdits()).toBeNull();
  engine.setZoom(2);
  engine.rotateClockwise();
  delayed.resolve(oldBytes);
  await expect(saving).resolves.toBe(oldBytes);
  expect(engine.getEditRevision()).toBe(revision);
  expect(engine.isDocumentDirty()).toBe(false);
  engine.dispose();
});
