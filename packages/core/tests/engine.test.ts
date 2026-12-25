import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

function createMockDoc(pageCount = 5): DocumentInfo {
  return {
    title: "mock.bin",
    mimeType: "application/x-mock",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      pageIndex: i,
      width: 600,
      height: 800,
      rotation: 0,
    })),
    outline: [],
  };
}

function createMockAdapter(pageCount = 5): DocumentAdapter {
  return {
    id: "mock",
    canHandle: (mimeType, fileName, bytes) =>
      mimeType === "application/x-mock" || fileName.endsWith(".mock") || bytes[0] === 1,
    load: vi.fn(async () => createMockDoc(pageCount)),
    renderPage: vi.fn(async () => undefined),
    dispose: vi.fn(),
  };
}

describe("VellumEngine", () => {
  it("initializes with expected defaults and notifies subscribers", () => {
    const engine = new VellumEngine();
    const seen: boolean[] = [];
    const unsubscribe = engine.subscribe((state) => {
      seen.push(state.loaded);
    });

    expect(seen).toEqual([false]);
    expect(engine.getState().zoom).toBe(1);
    expect(engine.getState().rotation).toBe(0);
    expect(engine.getState().currentPage).toBe(1);
    expect(engine.getState().errorCode).toBeNull();

    unsubscribe();
    engine.setZoom(1.5);
    expect(seen).toEqual([false]);
  });

  it("clamps zoom between 0.25 and 4 and cycles rotation", () => {
    const engine = new VellumEngine();
    engine.setZoom(0.01);
    expect(engine.getState().zoom).toBe(0.25);

    engine.setZoom(10);
    expect(engine.getState().zoom).toBe(4);

    engine.setZoom(1.234);
    expect(engine.getState().zoom).toBe(1.23);

    engine.rotateClockwise();
    expect(engine.getState().rotation).toBe(90);
    engine.rotateClockwise();
    expect(engine.getState().rotation).toBe(180);
    engine.rotateClockwise();
    expect(engine.getState().rotation).toBe(270);
    engine.rotateClockwise();
    expect(engine.getState().rotation).toBe(0);
  });

  it("loads via custom adapter, clamps page index, renders, and disposes", async () => {
    const adapter = createMockAdapter(4);
    const engine = new VellumEngine({ adapters: [adapter] });

    const doc = await engine.load(new Uint8Array([1, 2, 3]));
    expect(doc.pageCount).toBe(4);
    expect(engine.getState().loaded).toBe(true);
    expect(engine.getState().errorCode).toBeNull();

    engine.setCurrentPage(0);
    expect(engine.getState().currentPage).toBe(1);
    engine.setCurrentPage(99);
    expect(engine.getState().currentPage).toBe(4);

    await engine.renderPage(0, {} as HTMLCanvasElement, { scale: 2 });
    expect(adapter.renderPage).toHaveBeenCalledWith(0, expect.anything(), {
      scale: 2,
      rotation: 0,
      devicePixelRatio: undefined,
    });

    engine.dispose();
    expect(adapter.dispose).toHaveBeenCalledTimes(1);
  });

  it("throws structured VellumError for unsupported format and unloaded render", async () => {
    const engine = new VellumEngine();

    await expect(engine.renderPage(0, {} as HTMLCanvasElement)).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });

    await expect(engine.load(new Uint8Array([0x00, 0x01, 0x02]))).rejects.toBeInstanceOf(
      VellumError,
    );
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().errorCode).toBe("UNSUPPORTED_FORMAT");
  });

  it("ignores stale load completion and failure when a newer load supersedes it (#168)", async () => {
    let resolveA!: (doc: DocumentInfo) => void;
    let aStarted!: () => void;
    const aStartedPromise = new Promise<void>((r) => {
      aStarted = r;
    });
    let currentTitle = "none";
    const adapter: DocumentAdapter = {
      id: "mock",
      canHandle: () => true,
      load: vi.fn(async (src) => {
        if (src.bytes[0] === 1) {
          return new Promise<DocumentInfo>((res) => {
            resolveA = res;
            aStarted();
          });
        }
        currentTitle = "doc-B";
        return { ...createMockDoc(2), title: "doc-B" };
      }),
      renderPage: vi.fn(async () => undefined),
      saveDocument: vi.fn(async () => new TextEncoder().encode(currentTitle)),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    const loadA = engine.load(new Uint8Array([1]));
    await aStartedPromise;
    const docB = await engine.load(new Uint8Array([2]));
    expect(docB.title).toBe("doc-B");
    expect(engine.getState().document?.title).toBe("doc-B");

    resolveA({ ...createMockDoc(5), title: "doc-A" });
    await loadA;

    expect(engine.getState().loaded).toBe(true);
    expect(engine.getState().document?.title).toBe("doc-B");
    const saved = await engine.saveDocument();
    expect(new TextDecoder().decode(saved)).toBe("doc-B");
  });

  it("preserves previous document on failed load (#608, supersedes #169)", async () => {
    const adapter: DocumentAdapter = {
      id: "mock-save",
      canHandle: (_mime, _name, bytes) => bytes[0] === 1,
      load: vi.fn(async () => ({ ...createMockDoc(1), title: "doc-A" })),
      renderPage: vi.fn(async () => undefined),
      saveDocument: vi.fn(async () => new Uint8Array([1, 2, 3])),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1]));
    expect(engine.getState().loaded).toBe(true);

    await expect(engine.load(new Uint8Array([99]))).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
    });
    expect(engine.getState().loaded).toBe(true);
    expect(engine.getState().document?.title).toBe("doc-A");
    expect(await engine.saveDocument()).toEqual(new Uint8Array([1, 2, 3]));

    engine.clear();
    await expect(engine.load(new Uint8Array([99]))).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
    });
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().document).toBeNull();
    await expect(engine.saveDocument()).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });
  });

  it("resets loaded/document on dispose and ignores in-flight load completion (#176)", async () => {
    let resolveLoad!: (doc: DocumentInfo) => void;
    let loadStarted!: () => void;
    const loadStartedPromise = new Promise<void>((r) => {
      loadStarted = r;
    });
    const adapter: DocumentAdapter = {
      id: "mock",
      canHandle: () => true,
      load: vi.fn(
        () =>
          new Promise<DocumentInfo>((res) => {
            resolveLoad = res;
            loadStarted();
          }),
      ),
      renderPage: vi.fn(async () => undefined),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    const pending = engine.load(new Uint8Array([1]));
    await loadStartedPromise;
    engine.dispose();

    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().document).toBeNull();
    await expect(engine.renderPage(0, {} as HTMLCanvasElement)).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });

    resolveLoad(createMockDoc(3));
    await pending;
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().document).toBeNull();
    expect(adapter.dispose).toHaveBeenCalled();
  });

  it("keeps adapter worker alive on INVALID_PASSWORD while clearing active document state", async () => {
    const adapter: DocumentAdapter = {
      id: "mock-pw",
      canHandle: () => true,
      load: vi.fn(async (_src, opts) => {
        if (opts.password !== "secret") {
          throw new VellumError("INVALID_PASSWORD", "Password required.");
        }
        return createMockDoc(2);
      }),
      renderPage: vi.fn(async () => undefined),
      saveDocument: vi.fn(async () => new Uint8Array([1])),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    await expect(engine.load(new Uint8Array([1]))).rejects.toMatchObject({
      code: "INVALID_PASSWORD",
    });
    expect(adapter.dispose).not.toHaveBeenCalled();
    expect(engine.getState().loaded).toBe(false);
    expect(engine.getState().document).toBeNull();
    await expect(engine.saveDocument()).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });

    const doc = await engine.load(new Uint8Array([1]), { password: "secret" });
    expect(doc.pageCount).toBe(2);
    expect(engine.getState().loaded).toBe(true);
  });
});
