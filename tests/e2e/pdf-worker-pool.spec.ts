import path from "node:path";
import { expect, test } from "@playwright/test";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

test("a zero-queue PDF pool accepts work immediately after success or failure (#1415)", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async (url) => {
    const { PdfWorkerPool }: typeof import("../../packages/core/src/index.js") = await import(url);
    const source = "let count = 0; self.onmessage = () => self.postMessage(++count);";
    const workerUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    let created = 0;
    let terminated = 0;
    function createWorker() {
      const worker = new Worker(workerUrl);
      created++;
      return {
        next: () =>
          new Promise<number>((resolve, reject) => {
            worker.onmessage = ({ data }) => resolve(data);
            worker.onerror = ({ message }) => reject(new Error(message));
            worker.postMessage("next");
          }),
        terminate() {
          worker.terminate();
          terminated++;
        },
      };
    }

    async function exercise() {
      const pool = new PdfWorkerPool({ size: 1, maxQueueSize: 0, createWorker });
      try {
        let started!: () => void;
        const running = new Promise<void>((resolve) => {
          started = resolve;
        });
        const first = pool.enqueue((worker) => {
          const response = worker.next();
          started();
          return response;
        });
        // The request has been posted, but the Worker cannot reply until the next event.
        await running;
        const busy = pool.getStats();
        let overflowRan = false;
        let rejection = "";
        try {
          await pool.enqueue((worker) => {
            overflowRan = true;
            return worker.next();
          });
        } catch (error) {
          rejection = (error as Error).message;
        }
        const afterRefusal = pool.getStats();

        // Keep every await, snapshot and resubmission in the same browser continuation.
        // A helper promise or another Playwright call would hide a late slot release.
        const one = await first;
        const afterSuccess = pool.getStats();
        const two = await pool.enqueue((worker) => worker.next());
        const expected = new Error("Task failed");
        let caughtThrow = false;
        try {
          await pool.enqueue(() => {
            throw expected;
          });
        } catch (error) {
          caughtThrow = error === expected;
        }
        const afterThrow = pool.getStats();
        const three = await pool.enqueue((worker) => worker.next());

        let caughtRejection = false;
        try {
          await pool.enqueue(async (worker) => {
            await worker.next();
            throw expected;
          });
        } catch (error) {
          caughtRejection = error === expected;
        }
        const afterRejection = pool.getStats();
        const five = await pool.enqueue((worker) => worker.next());
        return {
          busy,
          afterRefusal,
          overflowRan,
          rejection,
          replies: [one, two, three, five],
          caughtThrow,
          caughtRejection,
          afterSuccess,
          afterThrow,
          afterRejection,
          final: pool.getStats(),
        };
      } finally {
        await pool.dispose();
      }
    }

    try {
      const observations = await exercise();
      return { ...observations, created, terminated };
    } finally {
      URL.revokeObjectURL(workerUrl);
    }
  }, `/@fs/${core}`);

  const idle = (completedCount: number) => ({
    workerCount: 1,
    busyWorkers: 0,
    pendingCount: 0,
    completedCount,
    cancelledCount: 0,
    fallbackToSingle: true,
  });
  const busy = { ...idle(0), busyWorkers: 1 };
  expect(result).toEqual({
    created: 1,
    terminated: 1,
    busy,
    afterRefusal: busy,
    overflowRan: false,
    rejection: expect.stringMatching(/queue limit/i),
    replies: [1, 2, 3, 5],
    caughtThrow: true,
    caughtRejection: true,
    afterSuccess: idle(1),
    afterThrow: idle(2),
    afterRejection: idle(3),
    final: idle(4),
  });
});
