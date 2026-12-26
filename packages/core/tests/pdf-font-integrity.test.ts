import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initPdfWorker } from "../src/adapters/worker-document-load.js";
import type { FontIntegrity } from "../src/fonts/font-integrity.js";
import { loadPdfiumFonts } from "../src/worker/pdfium-fonts.js";
import type { WorkerRequest, WorkerResponse } from "../src/worker/protocol.js";
import { RuntimeInit } from "../src/worker/runtime-assets.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

const base = "https://viewer.example.test/assets";
const directory = "https://app.example.test/fonts";
const hash = "a".repeat(64);

afterEach(() => vi.unstubAllGlobals());

describe("PDF Worker font integrity (#1146)", () => {
  it("passes a snapshot of font digests separately from runtime digests to the dedicated Worker", async () => {
    const messages: WorkerRequest[] = [];
    class TestWorker {
      onmessage?: (event: { data: WorkerResponse }) => void;
      terminate = vi.fn();
      postMessage(request: WorkerRequest) {
        messages.push(request);
        queueMicrotask(() =>
          this.onmessage?.({
            data: { id: request.id, ok: true, type: "init", engineVersion: "ready" },
          }),
        );
      }
    }
    vi.stubGlobal("Worker", TestWorker);
    vi.stubGlobal("location", { href: "https://app.example.test/demo/index.html" });
    const client = new PdfWorkerClient();
    const assetIntegrity = { "pdfium.wasm": "b".repeat(64) };
    const fontIntegrity = { sample: hash };
    try {
      const loading = initPdfWorker(client, base, {
        customFontUrl: "../fonts",
        assetIntegrity,
        fontIntegrity,
      });
      fontIntegrity.sample = "";
      await expect(loading).resolves.toBe("ready");
      expect(messages).toEqual([
        {
          id: expect.any(Number),
          type: "init",
          wasmBaseUrl: base,
          assetIntegrity,
          customFontUrl: directory,
          fontIntegrity: { sample: hash },
        },
      ]);
    } finally {
      client.dispose();
    }
  });

  it("preserves legacy init argument counts and distinguishes empty policies", async () => {
    const worker = { init: vi.fn(async () => "ready") };
    await initPdfWorker(worker, base, {});
    await initPdfWorker(worker, base, { customFontUrl: directory });
    await initPdfWorker(worker, base, { customFontUrl: directory, fontIntegrity: {} });
    await initPdfWorker(worker, base, { fontIntegrity: {} });
    await initPdfWorker(worker, base, { customFontUrl: "https://", fontIntegrity: {} });
    expect(worker.init.mock.calls).toEqual([
      [base],
      [base, undefined, undefined, directory],
      [base, undefined, undefined, directory, {}],
      [base, undefined, undefined, undefined, {}],
      [base, undefined, undefined, "", {}],
    ]);
  });

  it("shares a Worker only for equivalent lists, including during initialization", async () => {
    const init = new RuntimeInit();
    const load = vi.fn(async () => "ready");
    const first = init.start(base, undefined, load, directory, { a: hash, b: hash });
    expect(init.start(base, undefined, load, directory, { b: hash, a: hash })).toBe(first);
    await expect(first).resolves.toBe("ready");
    const policies: Array<FontIntegrity | undefined> = [
      { a: hash, b: "c".repeat(64) },
      { a: hash },
      {},
      undefined,
    ];
    for (const policy of policies) {
      await expect(init.start(base, undefined, load, directory, policy)).rejects.toMatchObject({
        code: "WASM_LOAD_FAILED",
      });
    }
    const legacy = new RuntimeInit();
    await legacy.start(base, undefined, load, directory);
    await expect(legacy.start(base, undefined, load, directory, {})).rejects.toMatchObject({
      code: "WASM_LOAD_FAILED",
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("checks each id even when an earlier verified alias has already loaded the same URL", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const manifest = {
      fontList: [
        { id: "sample", file: "shared.ttf" },
        { id: "other", file: "shared.ttf" },
      ],
    };
    const fetchFont = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("fonts.json") ? Response.json(manifest) : new Response(bytes),
    );
    const catalog = await loadPdfiumFonts(directory, fetchFont, undefined, undefined, {
      sample: digest,
      other: hash,
    });
    expect(catalog.fonts).toHaveLength(1);
    expect(catalog.match("sample", false)).toBe(catalog.fonts[0]);
    expect(catalog.match("other", false)).toBeUndefined();
    expect(catalog.hasIntegrityWarning).toBe(true);
    expect(fetchFont).toHaveBeenCalledTimes(2);
  });
});
