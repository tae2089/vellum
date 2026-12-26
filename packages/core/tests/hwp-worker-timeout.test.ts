import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDiagnosticSummary, VellumError } from "../src/errors.js";
import { formatErrorMessage } from "../src/i18n.js";
import type { DocumentInfo } from "../src/types.js";
import type { HwpWorkerRequest, HwpWorkerResponse } from "../src/worker/hwp-protocol.js";
import { HwpWorkerClient } from "../src/worker/hwp-worker-client.js";

const base = "https://viewer.invalid/wasm";
const documentInfo: DocumentInfo = {
  title: "fixture.hwp",
  mimeType: "application/x-hwp",
  pageCount: 1,
  pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
  outline: [],
};
const workers: MockWorker[] = [];

class MockWorker {
  readonly requests: HwpWorkerRequest[] = [];
  readonly terminate = vi.fn();
  onmessage: ((event: { data: HwpWorkerResponse }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;

  constructor() {
    workers.push(this);
  }

  postMessage(request: HwpWorkerRequest): void {
    expect(this.terminate).not.toHaveBeenCalled();
    this.requests.push(request);
  }

  lastId(type: HwpWorkerRequest["type"]): number {
    const last = this.requests.at(-1);
    if (last?.type !== type) throw new Error(`Expected ${type}, got ${last?.type}`);
    return last.id;
  }

  reply(data: HwpWorkerResponse): void {
    this.onmessage?.({ data });
  }

  get sent() {
    return this.requests.map(({ type }) => type);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", MockWorker);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  workers.length = 0;
});

const operations = {
  open: (client: HwpWorkerClient) => client.open(new Uint8Array([1]), documentInfo.title),
  renderSvg: (client: HwpWorkerClient) => client.renderPageSvg(0),
  getPageText: (client: HwpWorkerClient) => client.getPageText(0),
  search: (client: HwpWorkerClient) => client.search("fixture"),
  edit: (client: HwpWorkerClient) =>
    client.applyEdit({
      op: "applyParaFormat",
      sectionIndex: 0,
      paraIndex: 0,
      format: { align: "left" },
    }),
  export: (client: HwpWorkerClient) => client.exportDocument({ format: "hwpx" }),
};

async function initialize(client: HwpWorkerClient) {
  const pending = client.init(base);
  const worker = workers[workers.length - 1];
  worker.reply({ id: worker.lastId("init"), type: "init", ok: true, engineVersion: "fixture" });
  await expect(pending).resolves.toBe("fixture");
  expect(vi.getTimerCount()).toBe(0);
  return worker;
}

async function open(client: HwpWorkerClient, worker: MockWorker) {
  const pending = operations.open(client);
  worker.reply({ id: worker.lastId("open"), type: "open", ok: true, document: documentInfo });
  await expect(pending).resolves.toEqual(documentInfo);
  expect(vi.getTimerCount()).toBe(0);
}

function expectSameFailure(results: PromiseSettledResult<unknown>[], code: string) {
  const errors = results.map((result) => {
    if (result.status !== "rejected") throw new Error("Unexpected Worker success");
    return result.reason;
  });
  expect(errors[0]).toBeInstanceOf(VellumError);
  expect(errors[0]).toMatchObject({ code });
  for (const error of errors) expect(error).toBe(errors[0]);
}

async function expire(worker: MockWorker, tasks: Promise<unknown>[], milliseconds: number) {
  const results = Promise.allSettled(tasks);
  await vi.advanceTimersByTimeAsync(milliseconds - 1);
  expect(worker.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  const settled = await results;
  expectSameFailure(settled, milliseconds === 45_000 ? "HWP_INIT_TIMEOUT" : "HWP_REQUEST_TIMEOUT");
  expect(settled[0]).toMatchObject({
    reason: { details: { operation: worker.sent.at(-1), timeoutMs: milliseconds } },
  });
}

async function expectNeedsReopen(client: HwpWorkerClient) {
  for (const operation of Object.values(operations)) {
    await expect(operation(client)).rejects.toMatchObject({ code: "HWP_REOPEN_REQUIRED" });
  }
  await expect(client.close()).resolves.toBeUndefined();
  expect(workers).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
}

describe("HWP Worker deadlines and recovery (#1312, #1346)", () => {
  it("allows 45 seconds for initialization and permits an explicit fresh start", async () => {
    const client = new HwpWorkerClient();
    const pending = client.init(base);
    const [worker] = workers;
    await expire(worker, [pending], 45_000);
    await expectNeedsReopen(client);
    const fresh = await initialize(client);
    await open(client, fresh);
    expect(workers).toHaveLength(2);
    expect(worker.sent).toEqual(["init"]);
    expect(fresh.sent).toEqual(["init", "open"]);
    client.dispose();
  });

  it.each(Object.keys(operations) as Array<keyof typeof operations>)(
    "gives %s a 30 second deadline and does not retry automatically",
    async (type) => {
      const client = new HwpWorkerClient();
      const worker = await initialize(client);
      if (type !== "open") await open(client, worker);
      await expire(worker, [operations[type](client)], 30_000);
      await expectNeedsReopen(client);
      expect(worker.sent).toEqual(type === "open" ? ["init", "open"] : ["init", "open", type]);
      client.dispose();
      expect(worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it("rejects all pending work together after one second of closing and ignores stale events", async () => {
    const client = new HwpWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const lateReply = worker.onmessage;
    const lateError = worker.onerror;
    const render = operations.renderSvg(client);
    const id = worker.lastId("renderSvg");
    const edit = operations.edit(client);
    const save = operations.export(client);
    await expire(worker, [render, edit, save, client.close()], 1_000);
    await expectNeedsReopen(client);

    const fresh = await initialize(client);
    const opening = operations.open(client);
    // Deliver callbacks captured before terminate, as if they were already queued.
    lateReply?.({ data: { id, ok: true, type: "renderSvg", svg: "<svg/>" } });
    lateError?.({ message: "Late Worker failure", preventDefault: vi.fn() });
    fresh.reply({ id: fresh.lastId("open"), ok: true, type: "open", document: documentInfo });
    await expect(opening).resolves.toEqual(documentInfo);
    expect(worker.sent).toEqual(["init", "open", "renderSvg", "edit", "export", "close"]);
    expect(fresh.sent).toEqual(["init", "open"]);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(fresh.terminate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });

  it("retains the WASM initialization error when the Worker fails during init", async () => {
    const client = new HwpWorkerClient();
    const pending = client.init(base);
    const [worker] = workers;
    worker.onerror?.({ message: "Initialization failed", preventDefault: vi.fn() });
    await expect(pending).rejects.toMatchObject({ code: "WASM_LOAD_FAILED" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await expectNeedsReopen(client);
  });

  it("requires an explicit reopen after a Worker crash and never replays edits or saves", async () => {
    const client = new HwpWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const pending = Promise.allSettled([operations.edit(client), operations.export(client)]);
    worker.onerror?.({ message: "Worker stopped", preventDefault: vi.fn() });
    expectSameFailure(await pending, "HWP_REOPEN_REQUIRED");
    expect(worker.terminate).toHaveBeenCalledOnce();
    await expectNeedsReopen(client);
    const fresh = await initialize(client);
    await open(client, fresh);
    expect(worker.sent).toEqual(["init", "open", "edit", "export"]);
    expect(fresh.sent).toEqual(["init", "open"]);
    client.dispose();
  });

  it("rejects an ordinary error response individually and clears completed request timers", async () => {
    const client = new HwpWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const render = operations.renderSvg(client);
    const id = worker.lastId("renderSvg");
    const search = operations.search(client);
    worker.reply({ id, ok: false, code: "RENDER_FAILED", message: "Fixture render failed" });
    await expect(render).rejects.toMatchObject({
      code: "RENDER_FAILED",
      message: "Fixture render failed",
    });
    expect(vi.getTimerCount()).toBe(1);
    const result = { query: "fixture", matches: [] };
    worker.reply({ id: worker.lastId("search"), ok: true, type: "search", result });
    await expect(search).resolves.toEqual(result);
    const closing = client.close();
    worker.reply({ id: worker.lastId("close"), ok: true, type: "close" });
    await closing;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(workers).toHaveLength(1);
    client.dispose();
  });

  it("cancels pending deadlines on disposal without a second termination", async () => {
    const client = new HwpWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const pending = operations.getPageText(client);
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("preserves the current document when a replacement exceeds the page limit", async () => {
    const client = new HwpWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const replacement = client.open(new Uint8Array([2]), "replacement.hwp");
    worker.reply({
      id: worker.lastId("open"),
      ok: false,
      code: "HWP_PAGE_LIMIT",
      message: "Page limit exceeded",
    });
    await expect(replacement).rejects.toMatchObject({ code: "HWP_PAGE_LIMIT" });
    const render = operations.renderSvg(client);
    worker.reply({ id: worker.lastId("renderSvg"), ok: true, type: "renderSvg", svg: "<svg/>" });
    await expect(render).resolves.toBe("<svg/>");
    expect(workers).toHaveLength(1);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });

  it("stops the live document when an edit exceeds the page limit and fails a pending save", async () => {
    const client = new HwpWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const edit = operations.edit(client);
    const id = worker.lastId("edit");
    const save = operations.export(client);
    const failures = Promise.allSettled([edit, save]);
    worker.reply({ id, ok: false, code: "HWP_PAGE_LIMIT", message: "Page limit exceeded" });
    expect(await failures).toMatchObject([
      { status: "rejected", reason: { code: "HWP_PAGE_LIMIT" } },
      { status: "rejected", reason: { code: "HWP_REOPEN_REQUIRED" } },
    ]);
    await expectNeedsReopen(client);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.sent).toEqual(["init", "open", "edit", "export"]);
  });

  it("explains initialization timeout and recovery in both locales", () => {
    expect(formatErrorMessage("HWP_INIT_TIMEOUT", "ko")).toMatch(/초기화.*초과.*다시 열/);
    expect(formatErrorMessage("HWP_INIT_TIMEOUT", "en")).toMatch(
      /initialization timed out.*reopen/i,
    );
  });

  it.each(["HWP_REQUEST_TIMEOUT", "HWP_REOPEN_REQUIRED", "HWP_PAGE_LIMIT"] as const)(
    "warns about unsaved edits in safe diagnostics for %s",
    (code) => {
      const error = new VellumError(code, "internal diagnostic", {
        details: { operation: "edit" },
      });
      const ko = formatDiagnosticSummary(error, "ko", formatErrorMessage);
      const en = formatDiagnosticSummary(error, "en", formatErrorMessage);
      expect(ko).toEqual({
        code,
        locale: "ko",
        message: expect.stringMatching(/저장하지 않은.*손실될 수.*다시 열/),
      });
      expect(en).toEqual({
        code,
        locale: "en",
        message: expect.stringMatching(/unsaved edits may be lost.*reopen/i),
      });
    },
  );
});
