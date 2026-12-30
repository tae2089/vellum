import { afterEach, describe, expect, it, vi } from "vitest";
import { scriptWorker } from "../src/script-worker.js";
import { approveScript } from "../src/trusted-scripts.js";
import { acceptScriptPolicy, workerScriptUrl } from "../src/worker/script-approval.js";

const entry = "https://example.org/assets/pdf-worker.js";
const runtime = "https://example.org/wasm/pdfium.mjs";
const unlisted = "https://example.org/wasm/other.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Dedicated Worker script approval (#1165)", () => {
  it("rejects changed URLs and does not echo policy errors", () => {
    expect(() => approveScript({ createScriptURL: () => unlisted }, entry)).toThrow(
      "did not approve",
    );
    expect(() =>
      approveScript(
        {
          createScriptURL: () => {
            throw new Error("test policy");
          },
        },
        entry,
      ),
    ).toThrow("The host did not approve this script.");
  });

  it("preserves native objects and approves only the requested entry in each realm", async () => {
    const launched = vi.fn();
    const terminated = vi.fn();
    let received: MessagePort | undefined;
    vi.stubGlobal(
      "Worker",
      class {
        constructor(url: string) {
          launched(url);
        }
        postMessage(data: unknown, ports: MessagePort[]) {
          received = ports[0];
          expect(acceptScriptPolicy({ data, ports } as MessageEvent)).toBe(true);
        }
        terminate() {
          terminated();
        }
      },
    );
    const workerPolicy = vi.fn(
      (_name: string, rules: { createScriptURL(input: string): string }) => rules,
    );
    vi.stubGlobal("trustedTypes", { createPolicy: workerPolicy });
    const branded = { toString: () => entry };
    const createScriptURL = vi.fn((url: string) => {
      if (url === entry) return branded;
      if (url === runtime) return runtime;
      throw new TypeError("Unlisted");
    });
    const Approved = scriptWorker({ createScriptURL });
    expect(() => new Approved(unlisted)).toThrow("did not approve");
    expect(launched).not.toHaveBeenCalled();
    const worker = new Approved(new URL(entry));
    try {
      expect(launched.mock.calls[0][0]).toBe(branded);
      await expect(workerScriptUrl(runtime)).resolves.toBe(runtime);
      await expect(workerScriptUrl(unlisted)).rejects.toMatchObject({ code: "WASM_LOAD_FAILED" });
      expect(createScriptURL.mock.calls.flat()).toEqual([unlisted, entry, runtime, unlisted]);
      expect(workerPolicy).toHaveBeenCalledOnce();
      expect(workerPolicy.mock.calls[0][0]).toBe("vellum-worker");
      expect(() => workerPolicy.mock.calls[0][1].createScriptURL(runtime)).toThrow(
        "did not approve",
      );
    } finally {
      worker.terminate();
      received?.close();
    }
    expect(terminated).toHaveBeenCalledOnce();
  });
});

it.each([
  { threshold: 32, expectedThreshold: 32 },
  { threshold: Number.NaN, expectedThreshold: 16 },
  { threshold: Number.POSITIVE_INFINITY, expectedThreshold: 16 },
])(
  "sends a valid threshold to an independent diff Worker without cloning its policy ($threshold)",
  async ({ threshold, expectedThreshold }) => {
    const { diffRgbaBuffersAsync } = await import("../src/document-diff.js");
    const createScriptURL = vi.fn((input: string) => input);
    const options = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        onmessage?: (event: { data: unknown }) => void;
        constructor() {
          queueMicrotask(() => this.onmessage?.({ data: { kind: "ready" } }));
        }
        postMessage(message: { id?: number; options?: unknown }, transfer: MessagePort[]) {
          if (!message.id) {
            transfer[0].close();
            return;
          }
          options(structuredClone(message.options));
          this.onmessage?.({
            data: { id: message.id, kind: "diff-rgba", ok: true, result: { changedPixels: 1 } },
          });
        }
        terminate() {}
      },
    );
    const left = new Uint8Array(512 * 512 * 4);
    const right = left.slice();
    right[0] = 255;
    await expect(
      diffRgbaBuffersAsync(left, right, 512, 512, {
        threshold,
        trustedTypesPolicy: { createScriptURL },
      }),
    ).resolves.toMatchObject({ changedPixels: 1 });
    expect(createScriptURL).toHaveBeenCalledWith(expect.stringMatching(/office-worker\.js$/));
    expect(options).toHaveBeenCalledWith({ threshold: expectedThreshold });
  },
);
