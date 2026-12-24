import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, SearchResult } from "../src/types.js";
import { mergeAdjacentLineRects, normalizePdfRect } from "../src/worker/pdfium-search.js";

describe("Search API and coordinate normalization", () => {
  it("converts PDFium GetRect (left, top, right, bottom) to normalized top-left rect", () => {
    const rect = normalizePdfRect(60, 720, 180, 700, 600, 800);
    expect(rect.left).toBeCloseTo(0.1);
    expect(rect.top).toBeCloseTo(0.1);
    expect(rect.width).toBeCloseTo(0.2);
    expect(rect.height).toBeCloseTo(0.025);
  });

  it("handles blank query, delegates search, and falls back when unsupported", async () => {
    const mockResult: SearchResult = {
      query: "페이지",
      matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.05 }] }],
    };
    const searchAdapter: DocumentAdapter = {
      id: "search-mock",
      canHandle: () => true,
      load: vi.fn(async () => ({
        title: "doc.pdf",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
        outline: [],
      })),
      renderPage: vi.fn(async () => undefined),
      search: vi.fn(async () => mockResult),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [searchAdapter] });
    await expect(engine.search("테스트")).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });

    await engine.load(new Uint8Array([1, 2, 3]));
    expect(await engine.search("   ")).toEqual({ query: "   ", matches: [] });
    expect(await engine.search("페이지", { caseSensitive: true })).toEqual(mockResult);
    expect(searchAdapter.search).toHaveBeenCalledWith("페이지", { caseSensitive: true });

    const plainAdapter: DocumentAdapter = {
      id: "plain",
      canHandle: () => true,
      load: searchAdapter.load,
      renderPage: searchAdapter.renderPage,
      dispose: vi.fn(),
    };
    const engine2 = new VellumEngine({ adapters: [plainAdapter] });
    await engine2.load(new Uint8Array([1, 2, 3]));
    expect(await engine2.search("페이지")).toEqual({ query: "페이지", matches: [] });
  });

  it("merges adjacent same-line glyph rects while keeping separate lines and gaps split", () => {
    const koreanWord = [
      { left: 0.1, top: 0.2, width: 0.02, height: 0.025 },
      { left: 0.122, top: 0.2, width: 0.02, height: 0.025 },
      { left: 0.144, top: 0.201, width: 0.02, height: 0.024 },
    ];
    const merged = mergeAdjacentLineRects(koreanWord);
    expect(merged).toHaveLength(1);
    expect(merged[0].left).toBeCloseTo(0.1);
    expect(merged[0].width).toBeCloseTo(0.064);

    const separateLines = [
      { left: 0.8, top: 0.2, width: 0.1, height: 0.025 },
      { left: 0.1, top: 0.24, width: 0.1, height: 0.025 },
    ];
    expect(mergeAdjacentLineRects(separateLines)).toHaveLength(2);

    const wideGap = [
      { left: 0.1, top: 0.2, width: 0.04, height: 0.025 },
      { left: 0.2, top: 0.2, width: 0.04, height: 0.025 },
    ];
    expect(mergeAdjacentLineRects(wideGap)).toHaveLength(2);
  });
});
