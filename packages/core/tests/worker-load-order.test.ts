import { afterEach, describe, expect, it, vi } from "vitest";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import type { DocumentInfo } from "../src/types.js";
import { HwpWorkerClient } from "../src/worker/hwp-worker-client.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function info(title: string, width: number): DocumentInfo {
  return {
    title,
    mimeType: "application/octet-stream",
    pageCount: 1,
    pages: [{ pageIndex: 0, width, height: 155, rotation: 0 }],
    outline: [],
  };
}

const old = info("first", 345);
const current = info("second", 678);
const stale = { code: "DOCUMENT_OPEN_FAILED" };
const source = (fileName: string) => ({
  fileName,
  mimeType: "application/octet-stream",
  bytes: new Uint8Array([1]),
});

function fixture(kind: "pdf" | "hwp") {
  const pdf = kind === "pdf";
  const adapter = pdf ? new PdfWasmDocumentAdapter() : new HwpWasmDocumentAdapter();
  const client = pdf ? PdfWorkerClient.prototype : HwpWorkerClient.prototype;
  const init = vi.spyOn(client, "init").mockResolvedValue("ready");
  const open = vi.spyOn(client, "open").mockResolvedValue(current);
  const dispose = vi.spyOn(client, "dispose");
  const text = vi.spyOn(client, "getPageText").mockResolvedValue({
    pageIndex: 0,
    pageWidth: 678,
    pageHeight: 155,
    fullText: "current",
    spans: [],
  });
  const assertCurrent = async (worker: unknown) => {
    expect(await adapter.getPageText(0)).toMatchObject({ fullText: "current" });
    expect(text.mock.contexts.at(-1)).toBe(worker);
    expect(adapter).toMatchObject({ pages: current.pages });
  };
  return { adapter, init, open, dispose, assertCurrent };
}

describe.each(["pdf", "hwp"] as const)("%s Worker document lifetimes (#1287)", (kind) => {
  it("skips open when an old init resumes after replacement", async () => {
    const { adapter, init, open, assertCurrent } = fixture(kind);
    const gate = deferred<string>();
    init.mockReturnValueOnce(gate.promise);
    const first = adapter.load(source("a"), {});
    await adapter.load(source("b"), {});
    gate.resolve("ready");
    await expect(first).rejects.toMatchObject(stale);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][1]).toBe("b");
    await assertCurrent(open.mock.contexts[0]);
  });

  it("keeps the replacement client when the previous open returns late", async () => {
    const { adapter, open, dispose, assertCurrent } = fixture(kind);
    const gate = deferred<DocumentInfo>();
    open.mockReturnValueOnce(gate.promise);
    const first = adapter.load(source("a"), {});
    await Promise.resolve();
    expect(open).toHaveBeenCalledOnce();
    await adapter.load(source("b"), {});
    gate.resolve(old);
    await expect(first).rejects.toMatchObject(stale);
    expect(open.mock.contexts[0]).not.toBe(open.mock.contexts[1]);
    expect(dispose.mock.contexts).toEqual([open.mock.contexts[0]]);
    await assertCurrent(open.mock.contexts[1]);
  });

  it("preserves the committed worker on failure then releases it on success", async () => {
    const { adapter, open, dispose, assertCurrent } = fixture(kind);
    await adapter.load(source("b"), {});
    open.mockRejectedValueOnce(new Error("failed open"));
    await expect(adapter.load(source("bad"), {})).rejects.toThrow("failed open");
    expect(dispose.mock.contexts).toEqual([open.mock.contexts[1]]);
    await assertCurrent(open.mock.contexts[0]);
    await adapter.load(source("new"), {});
    expect(dispose.mock.contexts[1]).toBe(open.mock.contexts[0]);
    await assertCurrent(open.mock.contexts[2]);
  });

  it("invalidates a pending open even if its replacement fails before init", async () => {
    const { adapter, open, assertCurrent } = fixture(kind);
    await adapter.load(source("b"), {});
    const gate = deferred<DocumentInfo>();
    open.mockReturnValueOnce(gate.promise);
    const first = adapter.load(source("a"), {});
    await Promise.resolve();
    await expect(
      adapter.load(source("bad"), { assetsPath: "https://example.invalid/sdk" }),
    ).rejects.toThrow();
    gate.resolve(old);
    await expect(first).rejects.toMatchObject(stale);
    await assertCurrent(open.mock.contexts[0]);
  });

  it("will not republish a late open after dispose", async () => {
    const { adapter, open } = fixture(kind);
    const gate = deferred<DocumentInfo>();
    open.mockReturnValueOnce(gate.promise);
    const task = adapter.load(source("a"), {});
    await Promise.resolve();
    adapter.dispose();
    gate.resolve(old);
    await expect(task).rejects.toMatchObject(stale);
    await expect(adapter.getPageText(0)).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });
  });
});

it.each([true, false])(
  "guards progressive PDF and byte loads together (progressive first=%s)",
  async (progressiveFirst) => {
    const { adapter, open, assertCurrent } = fixture("pdf");
    if (!(adapter instanceof PdfWasmDocumentAdapter)) throw new Error("expected PDF");
    const gate = deferred<DocumentInfo>();
    const stats = {
      active: true,
      linearized: true,
      totalBytes: 1,
      loadedBytes: 1,
      requestCount: 1,
      rangeSupported: true,
      fallbackToFullGet: false,
      firstPageReady: true,
    };
    const progressive = vi
      .spyOn(PdfWorkerClient.prototype, "openProgressive")
      .mockImplementation(async () => ({
        document: progressiveFirst ? await gate.promise : current,
        stats,
      }));
    if (!progressiveFirst) open.mockReturnValueOnce(gate.promise);
    const load = (url: boolean) =>
      url ? adapter.loadProgressive("/a.pdf", {}) : adapter.load(source("b.pdf"), {});
    const first = load(progressiveFirst);
    await Promise.resolve();
    expect(progressiveFirst ? progressive : open).toHaveBeenCalledOnce();
    await load(!progressiveFirst);
    gate.resolve(old);
    await expect(first).rejects.toMatchObject(stale);
    await assertCurrent((progressiveFirst ? open : progressive).mock.contexts[0]);
  },
);

it("discards a delayed HWP SVG before it resizes the new document canvas", async () => {
  const { adapter } = fixture("hwp");
  const gate = deferred<string>();
  vi.spyOn(HwpWorkerClient.prototype, "renderPageSvg").mockReturnValue(gate.promise);
  await adapter.load(source("a.hwp"), {});
  const canvas = { width: 450, style: {}, getContext: vi.fn() };
  const render = adapter.renderPage(0, canvas as unknown as HTMLCanvasElement, { scale: 1 });
  await adapter.load(source("b.hwpx"), {});
  gate.resolve("<svg/>");
  await render;
  expect(canvas.width).toBe(450);
  expect(canvas.getContext).not.toHaveBeenCalled();
});
