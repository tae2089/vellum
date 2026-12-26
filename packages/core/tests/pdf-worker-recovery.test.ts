import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import type { DocumentInfo } from "../src/types.js";
import type { WorkerRequest, WorkerResponse } from "../src/worker/protocol.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

const base = "https://viewer.invalid/wasm";
const fixture: DocumentInfo = {
  title: "fixture.pdf",
  mimeType: "application/pdf",
  pageCount: 1,
  pages: [{ pageIndex: 0, width: 1, height: 1, rotation: 0 }],
  outline: [],
};
const workers: MockWorker[] = [];

class MockWorker {
  readonly requests: WorkerRequest[] = [];
  readonly terminate = vi.fn();
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;

  constructor() {
    workers.push(this);
  }

  postMessage(request: WorkerRequest): void {
    expect(this.terminate).not.toHaveBeenCalled();
    this.requests.push(request);
  }

  get sent() {
    return this.requests.map(({ type }) => type);
  }

  latestId(type: WorkerRequest["type"]): number {
    const request = this.requests.filter((item) => item.type === type).at(-1);
    if (!request) throw new Error(`Missing Worker request: ${type}`);
    return request.id;
  }

  reply(data: WorkerResponse): void {
    this.onmessage?.({ data });
  }
}

function interruption(id: number): WorkerResponse {
  return { id, ok: false, code: "PDF_WORKER_ABORTED", message: "Worker interrupted" };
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

async function initialize(client: PdfWorkerClient) {
  const loading = client.init(base);
  const worker = workers[workers.length - 1];
  worker.reply({ id: worker.latestId("init"), type: "init", ok: true, engineVersion: "fixture" });
  await expect(loading).resolves.toBe("fixture");
  return worker;
}

async function open(client: PdfWorkerClient, worker: MockWorker) {
  const opening = client.open(new Uint8Array([1]), fixture.title);
  worker.reply({ id: worker.latestId("open"), type: "open", ok: true, document: fixture });
  await expect(opening).resolves.toEqual(fixture);
  expect(vi.getTimerCount()).toBe(0);
}

function expectAborted(results: PromiseSettledResult<unknown>[]) {
  for (const result of results) {
    if (result.status !== "rejected") throw new Error("Interrupted work unexpectedly succeeded");
    expect(result.reason).toBeInstanceOf(VellumError);
    expect(result.reason).toMatchObject({ code: "PDF_WORKER_ABORTED" });
  }
}

describe("PdfWorkerClient recovery after a fatal response (#1710)", () => {
  it("does not recreate a disposed Worker from a reserved pool slot", async () => {
    const client = new PdfWorkerClient();
    const old = await initialize(client);
    await open(client, old);
    const pending = client.getPageText(0);
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
    expect(workers).toHaveLength(1);
    expect(old.terminate).toHaveBeenCalledOnce();
    const fresh = await initialize(client);
    await open(client, fresh);
    expect(fresh.sent).toEqual(["init", "open"]);
    client.dispose();
  });

  it.each(["request", "worker"])(
    "rejects active, queued and direct requests on a %s notification",
    async (notification) => {
      const client = new PdfWorkerClient({ poolSize: 1 });
      const worker = await initialize(client);
      await open(client, worker);
      const tasks = Promise.allSettled([
        client.render(0, 1, 1, 0),
        client.getPageText(0),
        client.getPageLinks(0),
        client.search("fixture"),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getPoolStats()).toMatchObject({ busyWorkers: 1, pendingCount: 2 });
      expect(worker.sent).toContain("render");
      expect(worker.sent).toContain("search");
      expect(worker.sent).not.toContain("getPageText");
      expect(worker.sent).not.toContain("getPageLinks");
      const posted = worker.sent;
      const id = notification === "request" ? worker.latestId("render") : 0;
      worker.reply(interruption(id));
      await vi.advanceTimersByTimeAsync(0);
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      expectAborted(await tasks);
      expect(client.getPoolStats()).toMatchObject({ busyWorkers: 0, pendingCount: 0 });

      const blocked = Promise.allSettled([
        client.search("fixture"),
        client.getPageText(0),
        client.open(new Uint8Array([2]), "another.pdf"),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      expect(workers).toHaveLength(1);
      expect(worker.sent).toEqual(posted);
      expect(vi.getTimerCount()).toBe(0);
      expectAborted(await blocked);
      client.dispose();
      expect(worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it("reopens with a fresh Worker and ignores late responses and errors from its predecessor", async () => {
    const client = new PdfWorkerClient();
    const old = await initialize(client);
    await open(client, old);
    const lateMessage = old.onmessage;
    const lateError = old.onerror;
    const search = client.search("fixture");
    const id = old.latestId("search");
    old.reply(interruption(id));
    await expect(search).rejects.toMatchObject({ code: "PDF_WORKER_ABORTED" });
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    const fresh = await initialize(client);
    expect(workers).toHaveLength(2);
    expect(fresh).not.toBe(old);
    const opening = client.open(new Uint8Array([2]), fixture.title);
    lateMessage?.({
      data: { id, type: "search", ok: true, result: { query: "fixture", matches: [] } },
    });
    lateMessage?.({ data: interruption(0) });
    lateError?.({ message: "Late event", preventDefault: vi.fn() });
    fresh.reply({ id: fresh.latestId("open"), type: "open", ok: true, document: fixture });
    await expect(opening).resolves.toEqual(fixture);
    const render = client.render(0, 1, 1, 0);
    await vi.advanceTimersByTimeAsync(0);
    const pixels = new Uint8ClampedArray([1, 2, 3, 255]);
    fresh.reply({
      id: fresh.latestId("render"),
      type: "render",
      ok: true,
      width: 1,
      height: 1,
      pixels: pixels.buffer,
    });
    await expect(render).resolves.toEqual(pixels);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(fresh.terminate).not.toHaveBeenCalled();
    expect(fresh.sent).toEqual(["init", "open", "render"]);
    client.dispose();
  });

  it("keeps old pool work out of an immediate reinitialization before its first dispatch", async () => {
    const client = new PdfWorkerClient({ poolSize: 1 });
    const old = await initialize(client);
    await open(client, old);
    // The first task has a pool slot but its microtask has not called postMessage yet.
    const tasks = Promise.allSettled([client.render(0, 1, 1, 0), client.getPageText(0)]);
    expect(client.getPoolStats()).toMatchObject({ busyWorkers: 1, pendingCount: 1 });
    old.reply(interruption(0));
    const restarting = client.init(base);
    await vi.advanceTimersByTimeAsync(0);
    expect(workers).toHaveLength(2);
    const fresh = workers[1];
    expect(old.sent).toEqual(["init", "open"]);
    expect(fresh.sent).toEqual(["init"]);
    expectAborted(await tasks);
    fresh.reply({ id: fresh.latestId("init"), type: "init", ok: true, engineVersion: "restarted" });
    await expect(restarting).resolves.toBe("restarted");
    await open(client, fresh);
    expect(old.terminate).toHaveBeenCalledOnce();
    client.dispose();
  });

  it("isolates an ordinary document-open failure and reuses the same Worker", async () => {
    const client = new PdfWorkerClient();
    const worker = await initialize(client);
    await open(client, worker);
    const opening = client.open(new Uint8Array([2]), "other.pdf");
    const search = client.search("fixture");
    worker.reply({
      id: worker.latestId("open"),
      ok: false,
      code: "DOCUMENT_OPEN_FAILED",
      message: "Fixture open failed",
    });
    await expect(opening).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
      message: "Fixture open failed",
    });
    expect(vi.getTimerCount()).toBe(1);
    const result = { query: "fixture", matches: [] };
    worker.reply({ id: worker.latestId("search"), type: "search", ok: true, result });
    await expect(search).resolves.toEqual(result);
    await open(client, worker);
    expect(workers).toHaveLength(1);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(worker.sent).toEqual(["init", "open", "open", "search", "open"]);
    client.dispose();
  });
});
