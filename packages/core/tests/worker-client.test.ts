import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

describe("PdfWorkerClient timeout recovery (#224)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("terminates a hung worker on timeout and spawns a fresh worker for the next request", async () => {
    const created: Array<{
      terminate: ReturnType<typeof vi.fn>;
      postMessage: ReturnType<typeof vi.fn>;
    }> = [];
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      postMessage = vi.fn((msg: { id: number; type: string }) => {
        // First worker hangs forever; second worker responds immediately.
        if (created.length === 2) {
          queueMicrotask(() => {
            this.onmessage?.({
              data: { id: msg.id, ok: true, type: "init", engineVersion: "fresh-ok" },
            } as MessageEvent);
          });
        }
      });
      constructor() {
        created.push(this);
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const client = new PdfWorkerClient({ requestTimeoutMs: 25 });
    await expect(client.init("/wasm")).rejects.toThrow(/timed out/i);
    expect(created[0]?.terminate).toHaveBeenCalledTimes(1);

    const ver = await client.init("/wasm");
    expect(ver).toBe("fresh-ok");
    expect(created).toHaveLength(2);
    client.dispose();
  });
});
