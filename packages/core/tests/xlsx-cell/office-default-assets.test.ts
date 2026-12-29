import { afterEach, describe, expect, it, vi } from "vitest";

/** Records what the client sends to its Office worker; no worker runs. */
const sent: { kind: string; wasmBaseUrl?: string }[] = [];
class MockWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror = null;
  constructor() {
    queueMicrotask(() => this.onmessage?.({ data: { kind: "ready" } }));
  }
  postMessage(message: { kind: string; wasmBaseUrl?: string }) {
    sent.push(message);
  }
  terminate() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  sent.length = 0;
});

describe("Office documents without `assetsPath`", () => {
  it.each(["parseDocxOffThread", "parsePptxOffThread", "parseXlsxOffThread"] as const)(
    "%s has the worker load the WASM from the default place",
    async (name) => {
      vi.resetModules();
      vi.stubGlobal("location", new URL("https://viewer.invalid/"));
      vi.stubGlobal("Worker", MockWorker);
      const client = await import("../../src/worker/office-worker-client.js");
      void client[name](new Uint8Array(4), "a");
      await vi.waitFor(() => expect(sent[0]?.kind).toBe("init-wasm"));
      expect(sent[0]?.wasmBaseUrl).toBe("https://viewer.invalid/vellum-assets/wasm");
    },
  );
});
