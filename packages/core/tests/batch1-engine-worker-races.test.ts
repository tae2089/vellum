import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import { SignerWorkflowController } from "../src/signer-workflow.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";
import { PdfWorkerPool } from "../src/worker/worker-pool.js";

function docInfo(title: string, pageCount = 1): DocumentInfo {
  return {
    title,
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      pageIndex: i,
      width: 612,
      height: 792,
      rotation: 0,
    })),
    outline: [],
  };
}

describe("Batch 1 regression tests (#280, #282, #285, #297, #313)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("#280 cancels in-flight mergeDocument when active document switches", async () => {
    const mergedTitles: string[] = [];
    let currentTitle = "A.pdf";
    const adapter: DocumentAdapter = {
      id: "mock-pdf",
      canHandle: () => true,
      load: async (src) => {
        currentTitle = src.fileName;
        return docInfo(src.fileName, 1);
      },
      renderPage: async () => {},
      mergeDocument: async () => {
        mergedTitles.push(currentTitle);
        return docInfo(`${currentTitle}+merged`, 2);
      },
      dispose: () => {},
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new File([new Uint8Array([1])], "A.pdf", { type: "application/pdf" }));

    let resolveRead: ((buf: ArrayBuffer) => void) | undefined;
    const delayedFile = {
      name: "C.pdf",
      type: "application/pdf",
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((res) => {
          resolveRead = res;
        }),
    } as unknown as File;

    const mergePromise = engine.mergeDocument(delayedFile);
    const mergeAssert = expect(mergePromise).rejects.toThrow(/changed/i);
    await engine.load(new File([new Uint8Array([2])], "B.pdf", { type: "application/pdf" }));
    await Promise.resolve();
    resolveRead?.(new Uint8Array([3]).buffer);

    await mergeAssert;
    expect(mergedTitles).toEqual([]);
    expect(engine.getState().document?.title).toBe("B.pdf");

    // Control: merge without switching succeeds
    const ok = await engine.mergeDocument(
      new File([new Uint8Array([4])], "D.pdf", { type: "application/pdf" }),
    );
    expect(ok.title).toBe("B.pdf+merged");
    expect(mergedTitles).toEqual(["B.pdf"]);
  });

  it("#282 disposes adapter retained after INVALID_PASSWORD on engine.dispose()", async () => {
    const disposeSpy = vi.fn();
    let failPassword = true;
    const adapter: DocumentAdapter = {
      id: "pw-pdf",
      canHandle: () => true,
      load: async () => {
        if (failPassword) throw new VellumError("INVALID_PASSWORD", "Password required");
        return docInfo("unlocked.pdf");
      },
      renderPage: async () => {},
      dispose: disposeSpy,
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await expect(engine.load(new Uint8Array([1]), { fileName: "locked.pdf" })).rejects.toThrow(
      /Password/,
    );
    expect(disposeSpy).toHaveBeenCalledTimes(0); // kept alive for retry
    engine.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    // Control: retry works before dispose
    failPassword = false;
    const engine2 = new VellumEngine({ adapters: [{ ...adapter, dispose: vi.fn() }] });
    const loaded = await engine2.load(new Uint8Array([1]), { fileName: "ok.pdf" });
    expect(loaded.title).toBe("unlocked.pdf");
  });

  it("#285 closes close()-only workers on pool constructor failure with and without fallback", async () => {
    const closeSpy1 = vi.fn();
    const closeSpy2 = vi.fn();
    const createFailingPool = (fallbackToSingle: boolean) => {
      let n = 0;
      return new PdfWorkerPool({
        size: 3,
        fallbackToSingle,
        createWorker: () => {
          n += 1;
          if (n === 1) return { close: closeSpy1 };
          if (n === 2) return { close: closeSpy2 };
          throw new Error("spawn failed");
        },
      });
    };

    const poolFallback = createFailingPool(true);
    expect(closeSpy1).toHaveBeenCalledTimes(0);
    expect(closeSpy2).toHaveBeenCalledTimes(1);
    await poolFallback.dispose();
    expect(closeSpy1).toHaveBeenCalledTimes(1);

    closeSpy1.mockClear();
    closeSpy2.mockClear();
    expect(() => createFailingPool(false)).toThrow("spawn failed");
    expect(closeSpy1).toHaveBeenCalledTimes(1);
    expect(closeSpy2).toHaveBeenCalledTimes(1);
  });

  it("#297 separates init timeout from RPC timeout and marks document for reopen after timeout", async () => {
    vi.useFakeTimers();
    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      postMessage = vi.fn((msg: { id: number; type: string }) => {
        if (msg.type === "init") {
          setTimeout(() => {
            this.onmessage?.({
              data: { id: msg.id, ok: true, type: "init", engineVersion: "0.2.0" },
            } as MessageEvent);
          }, 80); // slower than requestTimeoutMs (30ms) but faster than initTimeoutMs (200ms)
        }
        if (msg.type === "open") {
          this.onmessage?.({
            data: { id: msg.id, ok: true, type: "open", document: docInfo("a.pdf") },
          } as MessageEvent);
        }
      });
    }
    vi.stubGlobal("Worker", FakeWorker);

    const client = new PdfWorkerClient({ requestTimeoutMs: 30, initTimeoutMs: 200 });
    const initPromise = client.init("/wasm");
    await vi.advanceTimersByTimeAsync(85);
    await expect(initPromise).resolves.toBe("0.2.0");

    await expect(client.open(new Uint8Array([1]), "a.pdf")).resolves.toMatchObject({
      title: "a.pdf",
    });

    const slowSearch = client.search("never-replies");
    const slowAssert = expect(slowSearch).rejects.toThrow(/reopen/i);
    await vi.advanceTimersByTimeAsync(35);
    await slowAssert;

    await expect(client.getPageText(0)).rejects.toThrow(/reopen/i);
  });

  it("#313 allows sequential signer to complete or skip optional field after required field", async () => {
    const wf = new SignerWorkflowController(
      [
        { id: "a", name: "Alice", order: 1 },
        { id: "b", name: "Bob", order: 2 },
      ],
      { sequential: true },
    );
    wf.assignField({
      id: "a-req",
      signerId: "a",
      label: "Required",
      pageIndex: 0,
      rect: { left: 0, top: 0, width: 0.2, height: 0.1 },
      required: true,
    });
    wf.assignField({
      id: "a-opt",
      signerId: "a",
      label: "Optional",
      pageIndex: 0,
      rect: { left: 0.3, top: 0, width: 0.2, height: 0.1 },
      required: false,
    });
    wf.assignField({
      id: "b-req",
      signerId: "b",
      label: "Bob Req",
      pageIndex: 0,
      rect: { left: 0, top: 0.2, width: 0.2, height: 0.1 },
      required: true,
    });

    await wf.completeField("a-req", "sig-a");
    expect(wf.getActiveSigner()?.id).toBe("a");
    await wf.completeField("a-opt", "opt-a");
    expect(wf.getActiveSigner()?.id).toBe("b");
    await wf.completeField("b-req", "sig-b");
    expect(wf.getActiveSigner()).toBeNull();
  });
});
