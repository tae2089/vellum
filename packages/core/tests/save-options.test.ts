import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";
import { PdfWorkerTransport } from "../src/worker/pdf-worker-transport.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

const document: DocumentInfo = {
  title: "example.pdf",
  mimeType: "application/pdf",
  pageCount: 1,
  pages: [{ pageIndex: 0, width: 10, height: 10, rotation: 0 }],
  outline: [],
};
const bytes = new Uint8Array([1, 2, 3]);
const unsupported = Object.freeze({ includeAnnotations: true, scrubMetadata: true });
const ordinary = Object.freeze({ includeAnnotations: true, scrubMetadata: false });

const flatten = Object.freeze({ flatten: true, allowBreakingSignatures: true });
const withoutMarks = Object.freeze({ ...flatten, includeAnnotations: false });
const withMarks = { ...flatten, includeAnnotations: true };

afterEach(() => vi.restoreAllMocks());

async function expectUnsupported(request: Promise<Uint8Array>) {
  await expect(request).rejects.toBeInstanceOf(VellumError);
  await expect(request).rejects.toMatchObject({
    code: "PAGE_OPERATION_FAILED",
    message: expect.stringMatching(/metadata removal/i),
  });
}

describe("save options (#1159, #1539)", () => {
  it("rejects unsupported metadata removal before delegating to any adapter", async () => {
    const saveDocument = vi.fn(async () => bytes);
    const adapter: DocumentAdapter = {
      id: "fixture",
      canHandle: () => true,
      load: async () => document,
      renderPage: async () => {},
      saveDocument,
      dispose: vi.fn(),
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(bytes);
    await expectUnsupported(engine.saveDocument(unsupported));
    expect(saveDocument).not.toHaveBeenCalled();
    await expect(engine.saveDocument(ordinary)).resolves.toBe(bytes);
    expect(saveDocument).toHaveBeenCalledExactlyOnceWith({ includeAnnotations: true });
    await expect(engine.saveDocument()).resolves.toBe(bytes);
    expect(saveDocument).toHaveBeenLastCalledWith(undefined);
    await engine.saveDocument(flatten);
    expect(saveDocument).toHaveBeenLastCalledWith(withMarks);
    const legacy = Object.freeze({ ...flatten, scrubMetadata: false });
    await engine.saveDocument(legacy);
    expect(saveDocument).toHaveBeenLastCalledWith(withMarks);
    await engine.saveDocument(withoutMarks);
    expect(saveDocument).toHaveBeenLastCalledWith(withoutMarks);
    expect(flatten).not.toHaveProperty("includeAnnotations");
    engine.dispose();
  });

  it.each(["pdf adapter", "worker client"])(
    "checks direct %s saves before transport",
    async (path) => {
      const send = vi
        .spyOn(PdfWorkerTransport.prototype, "send")
        .mockImplementation(async (request) => {
          const { type } = request;
          if (type === "init") return { type, id: 1, ok: true, engineVersion: "test" };
          if (type === "open") return { type, id: 2, ok: true, document };
          if (type === "saveDocument") return { type, id: 3, ok: true, pdfBytes: bytes.buffer };
          throw new Error("Unexpected worker request");
        });
      const target = path === "pdf adapter" ? new PdfWasmDocumentAdapter() : new PdfWorkerClient();
      if (target instanceof PdfWasmDocumentAdapter) {
        await target.load({ fileName: document.title, mimeType: document.mimeType, bytes }, {});
      } else {
        await target.init("/assets");
        await target.open(bytes, document.title);
      }
      send.mockClear();
      await expectUnsupported(target.saveDocument(unsupported));
      expect(send).not.toHaveBeenCalled();
      await expect(target.saveDocument(ordinary)).resolves.toEqual(bytes);
      await expect(target.saveDocument()).resolves.toEqual(bytes);
      await target.saveDocument(flatten);
      await target.saveDocument(withoutMarks);
      expect(send.mock.calls.map(([request]) => request)).toEqual([
        { type: "saveDocument", options: { includeAnnotations: true } },
        { type: "saveDocument", options: undefined },
        { type: "saveDocument", options: withMarks },
        { type: "saveDocument", options: withoutMarks },
      ]);
      target.dispose();
    },
  );
});

describe("non-PDF encryption requests #2381", () => {
  const encrypted = { encryption: { userPassword: "test-placeholder" } };
  it("rejects before any non-PDF adapter can export unencrypted bytes", async () => {
    const saveDocument = vi.fn(async () => bytes);
    const adapter: DocumentAdapter = {
      id: "office",
      canHandle: () => true,
      load: async () => ({ ...document, mimeType: "application/vnd.ms-excel" }),
      renderPage: async () => {},
      saveDocument,
      dispose: vi.fn(),
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(bytes);
    await expect(engine.saveDocument(encrypted)).rejects.toMatchObject({
      code: "PAGE_OPERATION_FAILED",
      message: expect.stringMatching(/requires a PDF/),
    });
    expect(saveDocument).not.toHaveBeenCalled();
    await expect(engine.saveDocument()).resolves.toBe(bytes);
    engine.dispose();
  });
  it("rejects direct DOCX and HWP encrypted save requests", async () => {
    for (const adapter of [new DocxDocumentAdapter(), new HwpWasmDocumentAdapter()]) {
      await expect(adapter.saveDocument(encrypted)).rejects.toMatchObject({
        code: "PAGE_OPERATION_FAILED",
        message: expect.stringMatching(/requires a PDF/),
      });
      adapter.dispose();
    }
  });
});
