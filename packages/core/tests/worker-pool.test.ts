import { describe, expect, it, vi } from "vitest";
import { PdfWorkerPool, type PoolWorkerLike } from "../src/worker/worker-pool.js";

interface MockWorker extends PoolWorkerLike {
  id: number;
  close: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
}

function makeWorker(id: number): MockWorker {
  return {
    id,
    close: vi.fn(),
    terminate: vi.fn(),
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

describe("PdfWorkerPool", () => {
  it.each(["success", "synchronous throw", "asynchronous rejection"])(
    "makes a zero-queue slot reusable immediately after %s (#1415)",
    async (outcome) => {
      const pool = new PdfWorkerPool({ size: 1, maxQueueSize: 0, createWorker: makeWorker });
      const failure = new Error("Fixture task failed");
      const first = pool.enqueue(() => {
        if (outcome === "synchronous throw") throw failure;
        if (outcome === "asynchronous rejection") return Promise.reject(failure);
        return Promise.resolve("done");
      });
      // Await the pool promise directly: an async matcher would give cleanup another microtask.
      let result: unknown;
      try {
        result = await first;
      } catch (error) {
        result = error;
      }
      const completed = outcome === "success" ? 1 : 0;
      expect(result).toBe(outcome === "success" ? "done" : failure);
      expect(pool.getStats()).toMatchObject({
        busyWorkers: 0,
        pendingCount: 0,
        completedCount: completed,
        cancelledCount: 0,
      });
      expect(await pool.enqueue(async (worker) => worker.id)).toBe(0);
      expect(pool.getStats()).toMatchObject({
        busyWorkers: 0,
        pendingCount: 0,
        completedCount: completed + 1,
        cancelledCount: 0,
      });
      await pool.dispose();
    },
  );

  it("rejects excess work only while a zero-queue worker is actually busy", async () => {
    const pool = new PdfWorkerPool({ size: 1, maxQueueSize: 0, createWorker: makeWorker });
    const started = deferred<void>();
    const gate = deferred<string>();
    const active = pool.enqueue(() => {
      started.resolve();
      return gate.promise;
    });
    await started.promise;
    const extra = vi.fn(async () => "next");
    await expect(pool.enqueue(extra)).rejects.toThrow(/queue limit/i);
    expect(extra).not.toHaveBeenCalled();
    expect(pool.getStats()).toMatchObject({
      busyWorkers: 1,
      pendingCount: 0,
      completedCount: 0,
      cancelledCount: 0,
    });
    gate.resolve("done");
    expect(await active).toBe("done");
    expect(await pool.enqueue(extra)).toBe("next");
    expect(extra).toHaveBeenCalledOnce();
    expect(pool.getStats()).toMatchObject({ busyWorkers: 0, completedCount: 2 });
    await pool.dispose();
  });

  it("pumps queued work before the previous caller resumes on success and failure", async () => {
    const pool = new PdfWorkerPool({ size: 1, maxQueueSize: 1, createWorker: makeWorker });
    const first = deferred<string>();
    const second = deferred<string>();
    const third = deferred<string>();
    const running = pool.enqueue(() => first.promise);
    const waiting = pool.enqueue(() => second.promise);
    expect(pool.getStats()).toMatchObject({ busyWorkers: 1, pendingCount: 1, completedCount: 0 });

    first.resolve("first");
    expect(await running).toBe("first");
    expect(pool.getStats()).toMatchObject({ busyWorkers: 1, pendingCount: 0, completedCount: 1 });
    const last = pool.enqueue(() => third.promise);
    expect(pool.getStats()).toMatchObject({ busyWorkers: 1, pendingCount: 1, completedCount: 1 });

    const failure = new Error("Second task failed");
    second.reject(failure);
    try {
      await waiting;
      throw new Error("Expected second task to reject");
    } catch (error) {
      expect(error).toBe(failure);
    }
    expect(pool.getStats()).toMatchObject({ busyWorkers: 1, pendingCount: 0, completedCount: 1 });
    third.resolve("third");
    expect(await last).toBe("third");
    expect(pool.getStats()).toMatchObject({
      busyWorkers: 0,
      pendingCount: 0,
      completedCount: 2,
      cancelledCount: 0,
    });
    await pool.dispose();
  });

  it("runs tasks in parallel across pool workers and respects priority ordering", async () => {
    const started: string[] = [];
    const gate = deferred<void>();
    const pool = new PdfWorkerPool<MockWorker>({
      size: 2,
      createWorker: (i) => makeWorker(i),
    });

    const p1 = pool.enqueue(async (w) => {
      started.push(`hold-0:${w.id}`);
      await gate.promise;
      return "h0";
    });
    const p2 = pool.enqueue(async (w) => {
      started.push(`hold-1:${w.id}`);
      await gate.promise;
      return "h1";
    });

    const low = pool.enqueue(
      async () => {
        started.push("low");
        return "low";
      },
      { priority: "low" },
    );
    const high = pool.enqueue(
      async () => {
        started.push("high");
        return "high";
      },
      { priority: "high" },
    );
    const normal = pool.enqueue(
      async () => {
        started.push("normal");
        return "normal";
      },
      { priority: "normal" },
    );

    await Promise.resolve();
    expect(pool.getStats().busyWorkers).toBe(2);
    expect(pool.getStats().pendingCount).toBe(3);

    gate.resolve();
    const results = await Promise.all([p1, p2, low, high, normal]);
    expect(results).toEqual(["h0", "h1", "low", "high", "normal"]);
    expect(started.slice(2)).toEqual(["high", "normal", "low"]);
    expect(pool.getStats().completedCount).toBe(5);
    await pool.dispose();
  });

  it("cancels queued tasks via AbortSignal and tag", async () => {
    const gate = deferred<void>();
    const pool = new PdfWorkerPool<MockWorker>({
      size: 1,
      createWorker: (i) => makeWorker(i),
    });

    const blocker = pool.enqueue(async () => {
      await gate.promise;
      return "done";
    });

    const ac = new AbortController();
    const abortedTask = pool.enqueue(async () => "never-abort", { signal: ac.signal });
    const taggedTask = pool.enqueue(async () => "never-tag", { tag: "tile-p1" });
    const keptTask = pool.enqueue(async () => "kept", { tag: "tile-p2" });

    ac.abort();
    await expect(abortedTask).rejects.toThrow(/aborted/i);

    expect(pool.cancelPending("tile-p1")).toBe(1);
    await expect(taggedTask).rejects.toThrow(/tile-p1/);

    gate.resolve();
    expect(await blocker).toBe("done");
    expect(await keptTask).toBe("kept");
    expect(pool.getStats().cancelledCount).toBe(2);
    await pool.dispose();
  });

  it("falls back to single worker when spawning additional workers fails", async () => {
    const workers: MockWorker[] = [];
    const pool = new PdfWorkerPool<MockWorker>({
      size: 4,
      createWorker: (i) => {
        if (i >= 1) {
          throw new Error("worker quota reached");
        }
        const worker = makeWorker(i);
        workers.push(worker);
        return worker;
      },
    });

    const stats = pool.getStats();
    expect(stats.workerCount).toBe(1);
    expect(stats.fallbackToSingle).toBe(true);

    const val = await pool.enqueue(async (w) => w.id);
    expect(val).toBe(0);

    await pool.dispose();
    expect(workers[0]?.close).toHaveBeenCalledTimes(1);
    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);
  });

  it("rejects new tasks after dispose", async () => {
    const pool = new PdfWorkerPool<MockWorker>({
      size: 1,
      createWorker: (i) => makeWorker(i),
    });
    await pool.dispose();
    await expect(pool.enqueue(async () => 1)).rejects.toThrow(/disposed/i);
  });

  it("terminates already-created workers when pool construction fails with fallbackToSingle=false", () => {
    const created: MockWorker[] = [];
    expect(
      () =>
        new PdfWorkerPool<MockWorker>({
          size: 3,
          fallbackToSingle: false,
          createWorker: (i) => {
            if (i === 2) {
              throw new Error("boom at 2");
            }
            const worker = makeWorker(i);
            created.push(worker);
            return worker;
          },
        }),
    ).toThrow("boom at 2");

    expect(created).toHaveLength(2);
    expect(created[0]?.terminate).toHaveBeenCalledTimes(1);
    expect(created[1]?.terminate).toHaveBeenCalledTimes(1);
  });

  it("keeps only 1 worker and terminates extras when falling back to single worker after index 1", async () => {
    const created: MockWorker[] = [];
    const pool = new PdfWorkerPool<MockWorker>({
      size: 3,
      fallbackToSingle: true,
      createWorker: (i) => {
        if (i === 2) {
          throw new Error("quota at 2");
        }
        const worker = makeWorker(i);
        created.push(worker);
        return worker;
      },
    });

    expect(pool.getStats().workerCount).toBe(1);
    expect(pool.getStats().fallbackToSingle).toBe(true);
    expect(created[0]?.terminate).not.toHaveBeenCalled();
    expect(created[1]?.terminate).toHaveBeenCalledTimes(1);

    const gate = deferred<void>();
    let active = 0;
    let maxActive = 0;
    const t1 = pool.enqueue(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await gate.promise;
      active -= 1;
    });
    const t2 = pool.enqueue(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      active -= 1;
    });
    await Promise.resolve();
    expect(pool.getStats().busyWorkers).toBe(1);
    expect(pool.getStats().pendingCount).toBe(1);
    gate.resolve();
    await Promise.all([t1, t2]);
    expect(maxActive).toBe(1);
    await pool.dispose();
  });
});
