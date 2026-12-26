import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfficeWorkerRequest } from "../src/worker/office-worker.js";

const MAX_TIMEOUT = 2_147_483_647;
const bytes = new Uint8Array([1]);
const assetsPath = "/office";
const workers: MockWorker[] = [];
let client: typeof import("../src/worker/office-worker-client.js");

class MockWorker {
  readonly pending: OfficeWorkerRequest[] = [];
  readonly terminate = vi.fn();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor() {
    workers.push(this);
  }

  postMessage(request: OfficeWorkerRequest): void {
    expect(this.terminate).not.toHaveBeenCalled();
    this.pending.push(request);
  }

  reply(kind: OfficeWorkerRequest["kind"], ok = true): void {
    const index = this.pending.findIndex((request) => request.kind === kind);
    if (index < 0) throw new Error(`Missing pending request: ${kind}`);
    const [{ id }] = this.pending.splice(index, 1);
    const result = kind === "diff-rgba" ? { changedPixels: 0 } : { title: kind };
    const data = ok
      ? { id, kind, ok, loaded: true, result }
      : { id, ok, code: "DOCUMENT_OPEN_FAILED", message: "Parsing failed" };
    this.onmessage?.({ data });
  }
}

beforeEach(async () => {
  // The Worker and host timeout setting are shared by every viewer in this module.
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("Worker", MockWorker);
  vi.stubGlobal("location", new URL("https://viewer.invalid/"));
  client = await import("../src/worker/office-worker-client.js");
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  workers.length = 0;
});

function openSheet() {
  return client.parseXlsxOffThread(bytes, "fixture.xlsx", { assetsPath });
}

async function finishNewSheet(): Promise<MockWorker> {
  const count = workers.length;
  const sheet = openSheet();
  await vi.advanceTimersByTimeAsync(0);
  expect(workers).toHaveLength(count + 1);
  const worker = workers[count];
  expect(worker.pending).toContainEqual(
    expect.objectContaining({
      kind: "init-wasm",
      wasmBaseUrl: "https://viewer.invalid/office/wasm",
    }),
  );
  worker.reply("init-wasm");
  await vi.advanceTimersByTimeAsync(0);
  worker.reply("xlsx");
  await expect(sheet).resolves.toMatchObject({ title: "xlsx" });
  return worker;
}

async function expectIdleTermination(worker: MockWorker, timeout: number) {
  await vi.advanceTimersByTimeAsync(timeout - 1);
  expect(worker.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.onmessage).toBeNull();
  expect(worker.onerror).toBeNull();
}

describe("shared Office Worker idle timeout (#1315)", () => {
  it("keeps a completed session alive by default and reuses it for another viewer", async () => {
    const worker = await finishNewSheet();
    await vi.advanceTimersByTimeAsync(MAX_TIMEOUT);
    expect(worker.terminate).not.toHaveBeenCalled();
    const deck = client.parsePptxOffThread(bytes, "fixture.pptx", { assetsPath });
    await vi.advanceTimersByTimeAsync(0);
    worker.reply("pptx");
    await expect(deck).resolves.toMatchObject({ title: "pptx" });
    expect(workers).toHaveLength(1);
    expect(worker.pending).toHaveLength(0);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_TIMEOUT + 1])(
    "disables a previously scheduled idle timeout for %s",
    async (value) => {
      client.setOfficeWorkerIdleTimeout(30);
      const worker = await finishNewSheet();
      await vi.advanceTimersByTimeAsync(15);
      client.setOfficeWorkerIdleTimeout(value);
      await vi.advanceTimersByTimeAsync(MAX_TIMEOUT);
      expect(worker.terminate).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([1, MAX_TIMEOUT])("accepts the inclusive boundary %i ms", async (timeout) => {
    client.setOfficeWorkerIdleTimeout(timeout);
    await expectIdleTermination(await finishNewSheet(), timeout);
  });

  it("waits for WASM initialization even when a JS parse finishes early", async () => {
    client.setOfficeWorkerIdleTimeout(10);
    const sheet = openSheet();
    await vi.advanceTimersByTimeAsync(0);
    const [worker] = workers;
    // Warm-up may run in parallel with parsing or block dispatch until it completes.
    if (worker.pending.some((request) => request.kind === "xlsx")) worker.reply("xlsx");
    await vi.advanceTimersByTimeAsync(40);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.reply("init-wasm");
    await vi.advanceTimersByTimeAsync(0);
    if (worker.pending.some((request) => request.kind === "xlsx")) worker.reply("xlsx");
    await expect(sheet).resolves.toMatchObject({ title: "xlsx" });
    await expectIdleTermination(worker, 10);
  });

  it("starts the idle period only after both viewers finish their parses", async () => {
    client.setOfficeWorkerIdleTimeout(20);
    const sheet = openSheet();
    const deck = client.parsePptxOffThread(bytes, "fixture.pptx", { assetsPath });
    await vi.advanceTimersByTimeAsync(0);
    expect(workers).toHaveLength(1);
    const [worker] = workers;
    worker.reply("init-wasm");
    await vi.advanceTimersByTimeAsync(50);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.reply("xlsx");
    await expect(sheet).resolves.toMatchObject({ title: "xlsx" });
    await vi.advanceTimersByTimeAsync(50);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.reply("pptx");
    await expect(deck).resolves.toMatchObject({ title: "pptx" });
    await expectIdleTermination(worker, 20);
  });

  it("cancels a scheduled termination for a new visual diff and honors changes while busy", async () => {
    client.setOfficeWorkerIdleTimeout(20);
    const worker = await finishNewSheet();
    await vi.advanceTimersByTimeAsync(19);
    const pixels = new Uint8Array(4);
    const diff = client.diffRgbaBuffersOffThread(pixels, pixels, 1, 1);
    await vi.advanceTimersByTimeAsync(10);
    expect(worker.terminate).not.toHaveBeenCalled();
    client.setOfficeWorkerIdleTimeout(5);
    await vi.advanceTimersByTimeAsync(15);
    expect(workers).toHaveLength(1);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.reply("diff-rgba");
    await expect(diff).resolves.toMatchObject({ changedPixels: 0 });
    await expectIdleTermination(worker, 5);
  });

  it("restarts the entire countdown when an idle session's setting changes", async () => {
    const worker = await finishNewSheet();
    await vi.advanceTimersByTimeAsync(100);
    client.setOfficeWorkerIdleTimeout(30);
    await vi.advanceTimersByTimeAsync(25);
    client.setOfficeWorkerIdleTimeout(40);
    await expectIdleTermination(worker, 40);
  });

  it("recreates and initializes exactly one fresh Worker after each idle termination", async () => {
    client.setOfficeWorkerIdleTimeout(15);
    for (let index = 0; index < 3; index++) {
      const worker = await finishNewSheet();
      await expectIdleTermination(worker, 15);
    }
    expect(workers).toHaveLength(3);
    for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("treats a rejected parse as settled when no other work remains", async () => {
    client.setOfficeWorkerIdleTimeout(20);
    const sheet = client.parseXlsxOffThread(bytes, "fixture.xlsx");
    await vi.advanceTimersByTimeAsync(0);
    const [worker] = workers;
    worker.reply("xlsx", false);
    await expect(sheet).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    await expectIdleTermination(worker, 20);
  });

  it("clears the request deadline and resumes the idle timer if postMessage throws", async () => {
    client.setOfficeWorkerIdleTimeout(30);
    const worker = await finishNewSheet();
    await vi.advanceTimersByTimeAsync(20);
    const error = new Error("Worker transport unavailable");
    vi.spyOn(worker, "postMessage").mockImplementationOnce(() => {
      throw error;
    });
    await expect(openSheet()).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED", cause: error });
    await expectIdleTermination(worker, 30);
    expect(vi.getTimerCount()).toBe(0);
  });
});
