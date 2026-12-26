import { afterEach, describe, expect, it, vi } from "vitest";
import { AdapterLoad, guardLoad } from "../src/adapters/adapter-load.js";
import { LazyDocumentAdapter } from "../src/adapters/lazy-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
} from "../src/types.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const stale = { name: "VellumError", code: "DOCUMENT_OPEN_FAILED" };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const lazyBytes = new Uint8Array([1]);
const otherBytes = new Uint8Array([2]);

function pause() {
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    started,
    release,
    wait() {
      start();
      return released;
    },
  };
}

function info(title: string): DocumentInfo {
  return {
    title,
    mimeType: "application/test",
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 20, height: 30, rotation: 0 }],
    outline: [],
  };
}

function testAdapter(id: string, marker: number) {
  return {
    id,
    canHandle: (_mime, _name, bytes) => bytes[0] === marker,
    load: vi.fn<DocumentAdapter["load"]>().mockResolvedValue(info(id)),
    renderPage: vi.fn<DocumentAdapter["renderPage"]>().mockResolvedValue(undefined),
    dispose: vi.fn(),
  } satisfies DocumentAdapter;
}

function bitmap(width: number) {
  return { width, height: 10, close: vi.fn() };
}

describe("Cross-format image loads (#1287)", () => {
  it("closes a late bitmap even if its adapter was never active", async () => {
    const gate = pause();
    const late = bitmap(12);
    vi.stubGlobal("createImageBitmap", async () => {
      await gate.wait();
      return late;
    });
    const other = testAdapter("other", 2);
    const engine = new VellumEngine({ adapters: [other] });
    const first = engine.load(png);
    await Promise.race([gate.started, first]);
    const current = await engine.load(otherBytes);
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    expect(late.close).toHaveBeenCalledOnce();
    expect(engine.getState().document).toBe(current);
    await engine.renderPage(0, {} as HTMLCanvasElement);
    expect(other.renderPage).toHaveBeenCalledOnce();
    expect(other.dispose).not.toHaveBeenCalled();
    engine.dispose();
    expect(late.close).toHaveBeenCalledOnce();
  });

  it("preserves the original pixels when a newer non-image load fails", async () => {
    const gate = pause();
    const active = bitmap(24);
    const late = bitmap(12);
    vi.stubGlobal(
      "createImageBitmap",
      vi
        .fn()
        .mockResolvedValueOnce(active)
        .mockImplementationOnce(async () => {
          await gate.wait();
          return late;
        }),
    );
    const other = testAdapter("other", 2);
    const failed = new VellumError("DOCUMENT_OPEN_FAILED", "Rejected replacement");
    other.load.mockRejectedValueOnce(failed);
    const engine = new VellumEngine({ adapters: [other] });
    const original = await engine.load(png);
    const first = engine.load(png, { password: "test" });
    await Promise.race([gate.started, first]);
    await expect(engine.load(otherBytes)).rejects.toBe(failed);
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    expect(late.close).toHaveBeenCalledOnce();
    expect(active.close).not.toHaveBeenCalled();
    expect(engine.getState().document).toBe(original);
    expect(engine.getState()).toMatchObject({ loaded: true, loading: false, error: null });
    const context = {
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
    };
    const canvas = { style: {}, getContext: () => context } as unknown as HTMLCanvasElement;
    await engine.renderPage(0, canvas);
    expect(context.drawImage.mock.calls[0]?.[0]).toBe(active);
    engine.dispose();
    expect(active.close).toHaveBeenCalledOnce();
    expect(late.close).toHaveBeenCalledOnce();
  });
});

function delayedImport() {
  const gate = pause();
  const inner = testAdapter("inner", 1);
  const factory = vi.fn(async () => {
    await gate.wait();
    return inner;
  });
  const lazy = new LazyDocumentAdapter({
    id: "lazy",
    match: inner.canHandle,
    loadAdapter: factory,
  });
  return { gate, inner, factory, lazy };
}

describe("Lazy adapter load order (#1287)", () => {
  it("disposes an import that finishes after its engine was disposed", async () => {
    const { gate, inner, lazy } = delayedImport();
    const engine = new VellumEngine({ adapters: [lazy] });
    const first = engine.load(lazyBytes);
    await Promise.race([gate.started, first]);
    engine.dispose();
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    expect(inner.load).not.toHaveBeenCalled();
    expect(inner.dispose).toHaveBeenCalledOnce();
    expect(lazy.getLoadedAdapter()).toBeNull();
    expect(engine.getState().document).toBeNull();
  });

  it("skips a superseded import's document and can open this format later", async () => {
    const { gate, inner, lazy } = delayedImport();
    const engine = new VellumEngine({ adapters: [lazy, testAdapter("other", 2)] });
    const first = engine.load(lazyBytes);
    await Promise.race([gate.started, first]);
    const current = await engine.load(otherBytes);
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    expect(inner.load).not.toHaveBeenCalled();
    expect(engine.getState().document).toBe(current);
    await expect(engine.load(lazyBytes)).resolves.toMatchObject({ title: "inner" });
    expect(inner.load).toHaveBeenCalledOnce();
    engine.dispose();
  });

  it("passes only the latest of two direct requests sharing a pending import to the delegate", async () => {
    const { gate, inner, factory, lazy } = delayedImport();
    const source: LoadedDocumentSource = { bytes: lazyBytes, fileName: "first", mimeType: "" };
    const first = lazy.load(source, {});
    await gate.started;
    const next = { ...source, fileName: "second" };
    const second = lazy.load(next, {});
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    await expect(second).resolves.toMatchObject({ title: "inner" });
    expect(factory).toHaveBeenCalledOnce();
    expect(inner.load).toHaveBeenCalledExactlyOnceWith(next, {});
    lazy.dispose();
  });

  it("rechecks after an imported delegate finishes loading", async () => {
    const gate = pause();
    const inner = testAdapter("inner", 1);
    inner.load.mockImplementationOnce(async () => {
      await gate.wait();
      return info("old");
    });
    const lazy = new LazyDocumentAdapter({
      id: "lazy",
      match: inner.canHandle,
      loadAdapter: async () => inner,
    });
    const engine = new VellumEngine({ adapters: [lazy, testAdapter("other", 2)] });
    const first = engine.load(lazyBytes);
    await Promise.race([gate.started, first]);
    const current = await engine.load(otherBytes);
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    expect(engine.getState().document).toBe(current);
    engine.dispose();
  });
});

describe("Engine guards (#1287)", () => {
  it("does not invalidate a newer request when an obsolete one reaches the adapter late", () => {
    const loads = new AdapterLoad();
    const current = loads.begin({});
    expect(() => loads.begin(guardLoad({}, () => false))).toThrow(VellumError);
    expect(current).not.toThrow();
    loads.invalidate();
    expect(current).toThrow(VellumError);
  });

  it("carries the engine guard through progressive options without serializing it", async () => {
    const gate = pause();
    const loads = new AdapterLoad();
    const committed = vi.fn();
    const pdf = {
      ...testAdapter("pdf-wasm", 3),
      loadProgressive: vi.fn(async (_url: string, options: EngineOptions) => {
        const check = loads.begin(options);
        await gate.wait();
        check();
        committed();
        return info("old");
      }),
    };
    const fetch = vi.fn().mockRejectedValue(new Error("Unexpected download"));
    vi.stubGlobal("fetch", fetch);
    const engine = new VellumEngine();
    engine.registerAdapter(pdf);
    engine.registerAdapter(testAdapter("other", 2));
    const first = engine.load("https://example.invalid/old.pdf", {
      enableProgressiveStreaming: true,
      rangeChunkSize: 65536,
    });
    await Promise.race([gate.started, first]);
    const options = pdf.loadProgressive.mock.calls[0]?.[1];
    expect(structuredClone(options)).toMatchObject({ chunkSize: 65536 });
    const current = await engine.load(otherBytes);
    gate.release();
    await expect(first).rejects.toMatchObject(stale);
    expect(committed).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(engine.getState().document).toBe(current);
    engine.dispose();
  });
});
