import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import type { OfficeWorkerRequest } from "../src/worker/office-worker.js";

const MiB = 1024 * 1024;
const assets = { assetsPath: "/office" };
const documentXml = {
  name: "word/document.xml",
  data: new TextEncoder().encode(
    "<w:document><w:body><w:p><w:r><w:t>Example</w:t></w:r></w:p></w:body></w:document>",
  ),
};
const docx = buildStoredZip([documentXml]);
const workers: MockWorker[] = [];
let client: typeof import("../src/worker/office-worker-client.js");

class MockWorker {
  readonly pending: OfficeWorkerRequest[] = [];
  readonly terminate = vi.fn();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { preventDefault: () => void; message: string }) => void) | null = null;

  constructor() {
    workers.push(this);
  }

  postMessage(message: OfficeWorkerRequest): void {
    expect(this.terminate).not.toHaveBeenCalled();
    this.pending.push(message);
  }

  ready(): void {
    expect(this.pending).toHaveLength(0);
    this.onmessage?.({ data: { kind: "ready" } });
  }

  crash(): void {
    this.onerror?.({ preventDefault: vi.fn(), message: "Worker stopped" });
  }

  reply(kind: OfficeWorkerRequest["kind"], ok = true): void {
    const request = this.pending.shift();
    if (request?.kind !== kind) throw new Error(`Expected ${kind}, got ${request?.kind}`);
    const { id } = request;
    const result = "fileName" in request ? { title: request.fileName } : { changedPixels: 0 };
    const data = ok
      ? { id, kind, ok, loaded: true, result }
      : { id, ok, code: "DOCUMENT_OPEN_FAILED", message: "Fixture parse error" };
    this.onmessage?.({ data });
  }
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("https://viewer.invalid/"));
  vi.stubGlobal("Worker", MockWorker);
  client = await import("../src/worker/office-worker-client.js");
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  workers.length = 0;
});

function compare() {
  const pixel = new Uint8Array(4);
  return client.diffRgbaBuffersOffThread(pixel, pixel, 1, 1);
}

async function startDocument(worker: MockWorker, fileName: string) {
  worker.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(worker.pending).toMatchObject([
    { kind: "init-wasm", wasmBaseUrl: "https://viewer.invalid/office/wasm" },
    { kind: "docx", fileName },
  ]);
  worker.reply("init-wasm");
}

describe("Office Worker task isolation (#1536)", () => {
  it.each(["OFFICE_WORKER_TIMEOUT", "OFFICE_WORKER_FAILED"])(
    "rejects only the active document on %s and resumes queued work in a fresh Worker",
    async (code) => {
      const parser = await import("../src/adapters/docx/docx-parser.js");
      const fallback = vi.spyOn(parser, "parseDocxArchive");
      const first = client.parseDocxOffThread(docx, "first.docx", assets);
      const failure = expect(first).rejects.toMatchObject({ name: "VellumError", code });
      const next = client.parseDocxOffThread(docx, "next.docx", assets);
      const diff = compare();
      expect(workers).toHaveLength(1);
      const [old] = workers;
      await startDocument(old, "first.docx");
      if (code === "OFFICE_WORKER_TIMEOUT") {
        await vi.advanceTimersByTimeAsync(14_999);
        expect(old.terminate).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      } else {
        old.crash();
      }
      await failure;
      expect(old.terminate).toHaveBeenCalledOnce();
      expect(old.onmessage).toBeNull();
      expect(old.onerror).toBeNull();
      expect(workers).toHaveLength(2);

      const replacement = workers[1];
      await startDocument(replacement, "next.docx");
      // The queued document gets its own full processing interval after dispatch.
      await vi.advanceTimersByTimeAsync(14_999);
      expect(replacement.terminate).not.toHaveBeenCalled();
      expect(replacement.pending).toHaveLength(1);
      replacement.reply("docx");
      await expect(next).resolves.toMatchObject({ title: "next.docx" });
      replacement.reply("diff-rgba");
      await expect(diff).resolves.toMatchObject({ changedPixels: 0 });
      expect(fallback).not.toHaveBeenCalled();
      expect(workers).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("captures document, runtime and comparison inputs before the host can reuse them", async () => {
    const input = docx.slice();
    const pixel = new Uint8Array([21, 5, 8, 255]);
    const assetIntegrity = { "vellum_core.wasm": "a".repeat(64) };
    const options = { threshold: 21 };
    const open = client.parseDocxOffThread(input, "first.docx", { ...assets, assetIntegrity });
    const diff = client.diffRgbaBuffersOffThread(pixel, pixel, 1, 1, options);
    input.fill(0);
    pixel.fill(0);
    assetIntegrity["vellum_core.wasm"] = "b".repeat(64);
    options.threshold = 1;
    const [worker] = workers;
    worker.ready();
    expect(worker.pending[0]).toMatchObject({
      assetIntegrity: { "vellum_core.wasm": "a".repeat(64) },
    });
    expect(worker.pending).toHaveLength(1);
    worker.reply("init-wasm");
    const file = worker.pending[0];
    if (file.kind !== "docx") throw new Error("Expected a document");
    expect(new Uint8Array(file.bytes)).toEqual(docx);
    worker.reply("docx");
    await open;
    const compare = worker.pending[0];
    if (compare.kind !== "diff-rgba") throw new Error("Expected a comparison");
    expect(compare.options?.threshold).toBe(21);
    expect(new Uint8Array(compare.before)[0]).toBe(21);
    expect(new Uint8Array(compare.after)[0]).toBe(21);
    worker.reply("diff-rgba");
    await diff;
  });

  it.each([
    "before ready",
    "init crash",
    "init timeout",
    "post failure",
    "failed verification",
    "not loaded",
  ])("keeps queued documents local on %s with required Office assets (#1159)", async (stage) => {
    const options = { assetIntegrity: { "vellum_core.mjs": "a".repeat(64) } };
    const first = client.parseDocxOffThread(docx, "first.docx", options);
    const second = client.parseDocxOffThread(docx, "second.docx", options);
    const expected = { name: "VellumError", code: "WASM_LOAD_FAILED" };
    const failures = Promise.all([
      expect(first).rejects.toMatchObject(expected),
      expect(second).rejects.toMatchObject(expected),
    ]);
    const [worker] = workers;
    if (stage === "before ready") worker.crash();
    else if (stage === "post failure") {
      vi.spyOn(worker, "postMessage").mockImplementationOnce(() => {
        throw new Error("Could not send init");
      });
      worker.ready();
    } else {
      worker.ready();
      expect(worker.pending).toMatchObject([
        { kind: "init-wasm", wasmBaseUrl: "https://viewer.invalid/vellum-assets/wasm" },
      ]);
      if (stage === "init crash") worker.crash();
      if (stage === "init timeout") await vi.advanceTimersByTimeAsync(15_000);
      if (stage === "failed verification") worker.reply("init-wasm", false);
      if (stage === "not loaded") {
        const { id } = worker.pending[0];
        worker.onmessage?.({ data: { id, kind: "init-wasm", ok: true, loaded: false } });
      }
    }
    await failures;
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.pending.some((req) => "bytes" in req)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    const retry = client.parseDocxOffThread(docx, "next.docx", options);
    const next = workers[1];
    next.ready();
    expect(next.pending).toHaveLength(1);
    next.reply("init-wasm");
    next.reply("docx");
    await expect(retry).resolves.toMatchObject({ title: "next.docx" });
    const reused = client.parseDocxOffThread(docx, "again.docx", options);
    next.reply("docx");
    await expect(reused).resolves.toMatchObject({ title: "again.docx" });
    expect(workers).toHaveLength(2);
  });

  it("keeps optional initialization independent of document parsing (#1159)", async () => {
    const open = client.parseDocxOffThread(docx, "fixture.docx", {
      ...assets,
      assetIntegrity: { "pdfium.mjs": "a".repeat(64) },
    });
    const [worker] = workers;
    worker.ready();
    expect(worker.pending.map((req) => req.kind)).toEqual(["init-wasm", "docx"]);
    worker.reply("init-wasm", false);
    worker.reply("docx");
    await expect(open).resolves.toMatchObject({ title: "fixture.docx" });
  });

  it("can compare independent pixels after a required document check fails (#1159)", async () => {
    const open = client.parseDocxOffThread(docx, "sample.docx", {
      assetIntegrity: { "vellum_core.wasm": "" },
    });
    const diff = compare();
    const [worker] = workers;
    worker.ready();
    expect(worker.pending).toMatchObject([
      { kind: "init-wasm", assetIntegrity: { "vellum_core.wasm": "" } },
    ]);
    worker.reply("init-wasm", false);
    await expect(open).rejects.toMatchObject({ code: "WASM_LOAD_FAILED" });
    await expect(diff).resolves.toMatchObject({ changedPixels: 0 });
  });

  it("restarts after a delayed warm-up without cancelling an active task", async () => {
    const first = client.parseDocxOffThread(docx, "first.docx", assets);
    const [worker] = workers;
    worker.ready();
    await vi.advanceTimersByTimeAsync(10_000);
    worker.pending.shift(); // The optional WASM initialization never replies.
    worker.reply("docx");
    await first;
    const second = client.parseDocxOffThread(docx, "second.docx", assets);
    const third = client.parseDocxOffThread(docx, "third.docx", assets);
    await vi.advanceTimersByTimeAsync(5_001);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.reply("docx");
    await expect(second).resolves.toMatchObject({ title: "second.docx" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    await startDocument(workers[1], "third.docx");
    workers[1].reply("docx");
    await expect(third).resolves.toMatchObject({ title: "third.docx" });
  });

  it("preserves a document error and continues with a diff and a parse in order", async () => {
    const first = client.parseDocxOffThread(docx, "first.docx");
    const diff = compare();
    const next = client.parseDocxOffThread(docx, "next.docx");
    const [worker] = workers;
    worker.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.pending).toMatchObject([{ kind: "docx", fileName: "first.docx" }]);
    const failure = expect(first).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
      message: "Fixture parse error",
    });
    worker.reply("docx", false);
    await failure;
    expect(worker.pending).toMatchObject([{ kind: "diff-rgba" }]);
    worker.reply("diff-rgba");
    await expect(diff).resolves.toMatchObject({ changedPixels: 0 });
    expect(worker.pending).toMatchObject([{ kind: "docx", fileName: "next.docx" }]);
    worker.reply("docx");
    await expect(next).resolves.toMatchObject({ title: "next.docx" });
    expect(workers).toHaveLength(1);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("permits bounded JS parsing when module loading fails before ready", async () => {
    const parser = await import("../src/adapters/docx/docx-parser.js");
    const fallback = vi.spyOn(parser, "parseDocxArchive");
    const input = docx.slice();
    const first = client.parseDocxOffThread(input, "fixture.docx", assets);
    input.fill(0);
    const [worker] = workers;
    expect(worker.pending).toHaveLength(0);
    worker.crash();
    await expect(first).resolves.toMatchObject({ title: "fixture.docx" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(fallback).toHaveBeenCalledExactlyOnceWith(docx, "fixture.docx", true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("uses the Office Worker under Safari/WebKit User-Agent (#3868)", async () => {
  vi.stubGlobal("navigator", {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  });
  const parse = client.parseDocxOffThread(docx, "safari.docx");
  expect(workers).toHaveLength(1);
  const [worker] = workers;
  worker.ready();
  expect(worker.pending).toHaveLength(1);
  worker.reply("docx");
  await expect(parse).resolves.toMatchObject({ title: "safari.docx" });
});

describe("bounded Office fallback on no Worker", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", undefined);
  });

  afterEach(() => {
    expect(workers).toHaveLength(0);
  });

  const limit = { name: "VellumError", code: "OFFICE_FALLBACK_LIMIT" };

  it("still parses a small document and compares a single pixel", async () => {
    const parser = await import("../src/adapters/docx/docx-parser.js");
    const fallback = vi.spyOn(parser, "parseDocxArchive");
    await expect(client.parseDocxOffThread(docx, "fixture.docx")).resolves.toMatchObject({
      title: "fixture.docx",
    });
    expect(fallback).toHaveBeenCalledExactlyOnceWith(docx, "fixture.docx", true);
    await expect(compare()).resolves.toMatchObject({ totalPixels: 1, changedPixels: 0 });
  });

  it("rejects inputs above 16 MiB before inspecting ZIP entries", async () => {
    const zip = await import("../src/adapters/office-zip.js");
    const list = vi.spyOn(zip, "listZipEntries");
    const bytes = docx.slice();
    Object.defineProperty(bytes, "byteLength", { value: 16 * MiB + 1 });
    await expect(client.parseDocxOffThread(bytes, "fixture.docx")).rejects.toMatchObject(limit);
    expect(list).not.toHaveBeenCalled();
  });

  it("rejects more than 4096 stored entries without inflating data", async () => {
    const data = new Uint8Array();
    const entries = Array.from({ length: 4096 }, (_, i) => ({ name: `empty/${i}.txt`, data }));
    const bytes = buildStoredZip([documentXml, ...entries]);
    await expect(client.parseDocxOffThread(bytes, "fixture.docx")).rejects.toMatchObject(limit);
  });

  it("rejects cumulative declared sizes above 32 MiB before reading entry bodies", async () => {
    const zip = await import("../src/adapters/office-zip.js");
    const [entry] = zip.listZipEntries(docx);
    vi.spyOn(zip, "listZipEntries").mockReturnValue([
      { ...entry, uncompressedSize: 16 * MiB },
      { ...entry, name: "part.xml", uncompressedSize: 16 * MiB + 1 },
    ]);
    const read = vi.spyOn(zip, "readZipEntryText");
    await expect(client.parseDocxOffThread(docx, "fixture.docx")).rejects.toMatchObject(limit);
    expect(read).not.toHaveBeenCalled();
  });

  it("also enforces the actual read budget on a small stored entry", async () => {
    const zip = await import("../src/adapters/office-zip.js");
    const budget = vi.spyOn(zip, "createZipReadBudget").mockReturnValue({ remainingBytes: 1 });
    await expect(client.parseDocxOffThread(docx, "fixture.docx")).rejects.toMatchObject(limit);
    expect(budget).toHaveBeenCalledWith(32 * MiB);
  });

  it("rejects a comparison above 4,194,304 pixels before running a local diff", async () => {
    const diff = await import("../src/document-diff.js");
    const local = vi.spyOn(diff, "diffRgbaBuffers").mockImplementation(() => {
      throw new Error("Unexpected local diff");
    });
    const pixel = new Uint8Array(4);
    await expect(client.diffRgbaBuffersOffThread(pixel, pixel, 2048, 2049)).rejects.toMatchObject(
      limit,
    );
    expect(local).not.toHaveBeenCalled();
  });
});
