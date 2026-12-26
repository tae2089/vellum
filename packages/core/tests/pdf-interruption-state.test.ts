import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentInfo } from "../src/types.js";
import type { WorkerRequest, WorkerResponse } from "../src/worker/protocol.js";

const aborted = "PDF_WORKER_ABORTED";
const unsaved = "PDF_WORKER_ABORTED_UNSAVED";
const pdf = new TextEncoder().encode("%PDF-1.7");
const note: Annotation = {
  id: "note",
  pageIndex: 0,
  rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
  color: { r: 20, g: 40, b: 80, a: 255 },
  author: null,
  createdAt: null,
  kind: { type: "note", contents: "fixture" },
};
const fixture: DocumentInfo = {
  title: "fixture.pdf",
  mimeType: "application/pdf",
  pageCount: 1,
  pages: [{ pageIndex: 0, width: 100, height: 100, rotation: 0 }],
  outline: [],
};
let engine: VellumEngine;
let worker: MockWorker;
let failOpen: boolean;

class MockWorker {
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  readonly terminate = vi.fn();
  private readonly ids = new Map<WorkerRequest["type"], number>();

  constructor() {
    worker = this;
  }

  postMessage(request: WorkerRequest): void {
    const { id, type } = request;
    this.ids.set(type, id);
    if (type === "init") this.reply({ id, ok: true, type, engineVersion: "fixture" });
    if (type === "open") {
      if (failOpen) {
        this.reply({ id, ok: false, code: "DOCUMENT_OPEN_FAILED", message: "Open failed" });
      } else {
        this.reply({ id, ok: true, type, document: { ...fixture } });
      }
    }
    if (type === "rotatePage") {
      const pages = fixture.pages.map((page) => ({ ...page, rotation: request.deltaDegrees }));
      this.reply({ id, ok: true, type: "pageOp", document: { ...fixture, pages } });
    }
    if (type === "close") this.reply({ id, ok: true, type });
  }

  id(type: WorkerRequest["type"]): number {
    const id = this.ids.get(type);
    if (id === undefined) throw new Error(`Missing Worker request: ${type}`);
    return id;
  }

  reply(data: WorkerResponse): void {
    this.onmessage?.({ data });
  }

  abort(): void {
    this.reply({ id: 0, ok: false, code: aborted, message: "Worker interrupted" });
  }

  finishSave(): void {
    this.reply({
      id: this.id("saveDocument"),
      ok: true,
      type: "saveDocument",
      pdfBytes: pdf.slice().buffer,
    });
  }
}

beforeEach(async () => {
  failOpen = false;
  vi.stubGlobal("Worker", MockWorker);
  engine = new VellumEngine();
  await engine.load(pdf.slice());
});

afterEach(() => {
  engine.dispose();
  vi.unstubAllGlobals();
});

async function annotate(annotationId = note.id) {
  const adding = engine.addAnnotation({ ...note, id: annotationId });
  worker.reply({ id: worker.id("addAnnotation"), ok: true, type: "addAnnotation", annotationId });
  await expect(adding).resolves.toBe(annotationId);
}

function interrupt(expected: typeof aborted | typeof unsaved) {
  const document = engine.getState().document;
  expect(engine.getState().errorCode).toBeNull();
  worker.abort();
  expect(engine.getState()).toMatchObject({ loaded: true, loading: false, errorCode: expected });
  expect(engine.getState().document).toBe(document);
}

describe("PDF interruption state in VellumEngine (#1710)", () => {
  it("keeps a no-op annotation removal clean", async () => {
    const removal = engine.removeAnnotation("absent");
    worker.reply({
      id: worker.id("removeAnnotation"),
      ok: true,
      type: "removeAnnotation",
      changed: false,
    });
    await expect(removal).resolves.toBe(false);
    interrupt(aborted);
  });

  it("warns about an annotation still in flight when the worker stops", async () => {
    const adding = engine.addAnnotation(note);
    worker.id("addAnnotation");
    interrupt(unsaved);
    await expect(adding).rejects.toMatchObject({ code: aborted });
    expect(engine.getState().errorCode).toBe(unsaved);
  });

  it.each([undefined, false, true])(
    "tracks a successful save with includeAnnotations=%s",
    async (includeAnnotations) => {
      await annotate();
      const saving = engine.saveDocument(
        includeAnnotations === undefined ? undefined : { includeAnnotations },
      );
      worker.finishSave();
      await expect(saving).resolves.toEqual(pdf);
      interrupt(includeAnnotations ? aborted : unsaved);
    },
  );

  it.each([
    [{ flatten: true }, aborted],
    [{ flatten: true, includeAnnotations: false }, unsaved],
  ] as const)("tracks flattened annotations for %j", async (options, expected) => {
    await annotate();
    const saving = engine.saveDocument(options);
    worker.finishSave();
    await expect(saving).resolves.toEqual(pdf);
    interrupt(expected);
  });

  it("includes annotations saved immediately after the edit queue settles", async () => {
    const adding = annotate();
    await engine.getPendingEdits();
    const saving = engine.saveDocument({ includeAnnotations: true });
    worker.finishSave();
    await Promise.all([adding, saving]);
    interrupt(aborted);
  });

  it("keeps the warning when the save fails", async () => {
    await annotate();
    const saving = engine.saveDocument({ includeAnnotations: true });
    worker.reply({
      id: worker.id("saveDocument"),
      ok: false,
      code: "PAGE_OPERATION_FAILED",
      message: "Save failed",
    });
    await expect(saving).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    interrupt(unsaved);
  });

  it("does not mark a newer annotation as saved by an earlier request", async () => {
    await annotate();
    const saving = engine.saveDocument({ includeAnnotations: true });
    await annotate("second");
    worker.finishSave();
    await saving;
    interrupt(unsaved);
  });

  it("requires a settled annotation snapshot when the save starts", async () => {
    await annotate();
    const removing = engine.removeAnnotation("absent");
    const saving = engine.saveDocument({ includeAnnotations: true });
    worker.reply({
      id: worker.id("removeAnnotation"),
      ok: true,
      type: "removeAnnotation",
      changed: false,
    });
    await expect(removing).resolves.toBe(false);
    worker.finishSave();
    await saving;
    interrupt(unsaved);
  });

  it("tracks removal by an empty replacement after a successful save", async () => {
    await annotate();
    const saving = engine.saveDocument({ includeAnnotations: true });
    worker.finishSave();
    await saving;
    const replacing = engine.importXfdf("<xfdf/>", { mode: "replace" });
    worker.reply({
      id: worker.id("listAnnotations"),
      ok: true,
      type: "listAnnotations",
      annotations: [note],
    });
    worker.reply({ id: worker.id("importXfdf"), ok: true, type: "importXfdf", count: 0 });
    await expect(replacing).resolves.toBe(0);
    interrupt(unsaved);
  });

  it.each([false, true])(
    "reports idle interruption after page rotation with annotation=%s",
    async (withAnnotation) => {
      if (withAnnotation) await annotate();
      const original = engine.getState().document;
      const rotated = await engine.rotatePage(0, 90);
      expect(rotated).not.toBe(original);
      expect(engine.getState().document).toBe(rotated);
      expect(engine.isDocumentDirty()).toBe(true);
      const listener = vi.fn();
      const unsubscribe = engine.subscribe(listener);
      listener.mockClear();
      const expected = withAnnotation ? unsaved : aborted;
      interrupt(expected);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: expected, document: rotated }),
      );
      unsubscribe();
    },
  );

  it.each(["before", "during"])(
    "retains an interruption %s a failed reopen and clears it on success",
    async (timing) => {
      await annotate();
      const original = engine.getState().document;
      const firstWorker = worker;
      if (timing === "before") interrupt(unsaved);
      failOpen = true;
      const opening = engine.load(pdf.slice());
      expect(engine.getState().loading).toBe(true);
      if (timing === "during") firstWorker.abort();
      await expect(opening).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
      expect(engine.getState()).toMatchObject({ loaded: true, loading: false, errorCode: unsaved });
      expect(engine.getState().document).toBe(original);

      failOpen = false;
      const reopened = await engine.load(pdf.slice());
      expect(reopened).not.toBe(original);
      expect(engine.getState().document).toBe(reopened);
      expect(worker).not.toBe(firstWorker);
      interrupt(aborted);
    },
  );
});
