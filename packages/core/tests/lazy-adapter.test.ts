import { describe, expect, it, vi } from "vitest";
import { LazyDocumentAdapter } from "../src/adapters/lazy-adapter.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

describe("Slice 30.1 LazyDocumentAdapter (#370)", () => {
  it("matches synchronously without loading, then loads once and delegates", async () => {
    const mockInfo: DocumentInfo = {
      title: "Sample",
      mimeType: "application/x-mock",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 100, height: 100, rotation: 0 }],
      outline: [],
    };
    const inner: DocumentAdapter = {
      id: "mock",
      canHandle: () => true,
      load: vi.fn(async () => mockInfo),
      renderPage: vi.fn(async () => {}),
      getPageText: vi.fn(async (pageIndex) => ({
        pageIndex,
        pageWidth: 100,
        pageHeight: 100,
        fullText: "hello",
        spans: [],
      })),
      dispose: vi.fn(),
    };
    const loadAdapter = vi.fn(async () => inner);

    const lazy = new LazyDocumentAdapter({
      id: "mock",
      match: (_m, name) => name.endsWith(".mock"),
      loadAdapter,
    });

    expect(lazy.canHandle("", "doc.pdf", new Uint8Array())).toBe(false);
    expect(lazy.canHandle("", "doc.mock", new Uint8Array())).toBe(true);
    expect(loadAdapter).not.toHaveBeenCalled();

    const loaded = await lazy.load(
      { bytes: new Uint8Array([1]), fileName: "doc.mock", mimeType: "application/x-mock" },
      {},
    );
    expect(loaded).toBe(mockInfo);
    expect(loadAdapter).toHaveBeenCalledTimes(1);

    await lazy.load(
      { bytes: new Uint8Array([2]), fileName: "doc2.mock", mimeType: "application/x-mock" },
      {},
    );
    expect(loadAdapter).toHaveBeenCalledTimes(1);

    const text = await lazy.getPageText(0);
    expect(text.fullText).toBe("hello");

    lazy.dispose();
    expect(inner.dispose).toHaveBeenCalledTimes(1);
  });
});
