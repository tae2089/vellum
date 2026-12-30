import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, PageInfo } from "../src/types.js";
import { searchDocument } from "../src/worker/pdfium-search.js";
import {
  buildLineBreakCollapsed,
  buildLineBreakSpaced,
  findCrossLineRanges,
  hasLineBreakOrSoftHyphen,
} from "../src/worker/pdfium-search-collapse.js";
import { extractPageText } from "../src/worker/pdfium-text.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { searchWithRustIndex } from "../src/worker/search-index-bridge.js";

function mockPdfiumForText(raw: string, nativeHits: Array<{ start: number; count: number }> = []) {
  const memory = new ArrayBuffer(8192);
  const doubles = new Float64Array(memory);
  const heap = new Uint8Array(memory);
  let ptr = 64;
  let hitIdx = -1;

  // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
  return {
    HEAPU8: heap,
    HEAP32: new Int32Array(memory),
    HEAPF64: doubles,
    _malloc: (size: number) => {
      const start = ptr;
      ptr += Math.ceil(size / 8) * 8;
      return start;
    },
    _free: () => undefined,
    _FPDF_LoadPage: (_doc: number, index: number) => index + 1,
    _FPDF_ClosePage: () => undefined,
    _FPDFText_LoadPage: (page: number) => page,
    _FPDFText_ClosePage: () => undefined,
    _FPDFText_CountChars: () => raw.length,
    _FPDFText_GetUnicode: (_text: number, index: number) => raw.charCodeAt(index),
    _FPDFText_GetFontSize: () => 12,
    _FPDFText_GetCharBox: (_t: number, i: number, l: number, r: number, b: number, t: number) => {
      doubles[l >> 3] = 10 + (i % 20) * 6;
      doubles[r >> 3] = 15 + (i % 20) * 6;
      doubles[b >> 3] = 700 - Math.floor(i / 20) * 16;
      doubles[t >> 3] = 712 - Math.floor(i / 20) * 16;
      return 1;
    },
    _FPDF_GetPageSizeByIndexF: () => 1,
    _FPDF_PageToDevice: () => 0,
    _FPDFPage_GetRotation: () => 0,
    _FPDFText_FindStart: () => {
      hitIdx = -1;
      return 1;
    },
    _FPDFText_FindNext: () => Number(++hitIdx < nativeHits.length),
    _FPDFText_GetSchResultIndex: () => nativeHits[hitIdx].start,
    _FPDFText_GetSchCount: () => nativeHits[hitIdx].count,
    _FPDFText_FindClose: () => undefined,
    _FPDFText_CountRects: (_t: number, start: number, count: number) =>
      hasLineBreakOrSoftHyphen(raw.slice(start, start + count)) ? 2 : 1,
    _FPDFText_GetRect: (_t: number, line: number, l: number, t: number, r: number, b: number) => {
      doubles[l >> 3] = 10;
      doubles[r >> 3] = 60;
      doubles[t >> 3] = 712 - line * 16;
      doubles[b >> 3] = 700 - line * 16;
      return 1;
    },
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
}

function mockCoreReturning(hits: Array<{ pageIndex: number; startChar: number; charLen: number }>) {
  // biome-ignore-start lint/style/useNamingConvention: Mock Rust WASM ABI symbols
  return {
    HEAPU8: new Uint8Array(2048),
    _malloc: () => 64,
    _free: () => undefined,
    _vellum_rs_index_set_page: vi.fn(() => 1),
    _vellum_rs_index_clear: vi.fn(),
    _vellum_rs_index_search_json: vi.fn(() => 512),
    _vellum_rs_free_string: vi.fn(),
    UTF8ToString: () => JSON.stringify(hits),
  } as unknown as VellumCoreModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock Rust WASM ABI symbols
}

const page0: PageInfo = { pageIndex: 0, width: 612, height: 792, rotation: 0 };

describe("Phase 96-4: hyphenated & cross-line phrase search (#1427)", () => {
  it("collapses PDFium U+0002 / U+FFFE, soft hyphen (U+00AD), and CR/LF hyphens", () => {
    const raw =
      "con\u0002tract con\ufffetract con\u00adtract con-\ntract con-\r\ntract con-\rtract";
    expect(buildLineBreakCollapsed(raw).text).toBe(
      "contract contract contract contract contract contract",
    );

    const ranges = findCrossLineRanges(raw, /contract/gi, true, true);
    expect(ranges).toEqual([
      { start: 0, length: 9 },
      { start: 10, length: 9 },
      { start: 20, length: 9 },
      { start: 30, length: 10 },
      { start: 41, length: 11 },
      { start: 53, length: 10 },
    ]);

    const pdfium = mockPdfiumForText(raw);
    const result = searchDocument(pdfium, 1, [page0], "contract");
    expect(result.matches).toHaveLength(6);
    expect(result.matches.every((m) => m.rects.length === 2)).toBe(true);
  });

  it.each([
    ["co\u00adoper\u00adate", "operate"],
    ["c\u00ado\u00adoperate", "co"],
  ])(
    "does not supplement whole-word search with a hyphen-joined fragment of %j (#4250)",
    async (text, query) => {
      const regex = new RegExp(query, "g");
      expect(findCrossLineRanges(text, regex, true, false)).toHaveLength(1);
      const result = await searchWithRustIndex(
        mockPdfiumForText(text),
        1,
        mockCoreReturning([]),
        1,
        [page0],
        new Set([0]),
        () => undefined,
        query,
        { wholeWord: true },
      );
      expect(result.matches).toEqual([]);
      expect(findCrossLineRanges(text, /cooperate/g, true, true)).toEqual([
        { start: 0, length: text.length },
      ]);
      expect(findCrossLineRanges("co oper\u00adate", /operate/g, true, true)).toEqual([
        { start: 3, length: 8 },
      ]);
    },
  );

  it.each(["\n", "\r\n", "\u2028"])(
    "matches a cross-line phrase across %j with original UTF-16 offsets (#4251)",
    (separator) => {
      expect(findCrossLineRanges(`😀 foo${separator}bar`, /foo bar/g, true, true)).toEqual([
        { start: 3, length: 6 + separator.length },
      ]);
    },
  );

  it("preserves paragraph boundaries and other whitespace in cross-line search (#4251)", () => {
    for (const separator of ["\u2029", "\u0085", "\t"]) {
      const raw = `foo${separator}bar`;
      expect(findCrossLineRanges(raw, /foo bar|foobar/g, true, true)).toEqual([]);
      expect(buildLineBreakCollapsed(raw).text).toBe(raw);
      expect(buildLineBreakSpaced(raw).text).toBe(raw);
    }
    expect(findCrossLineRanges("foo-\u2029bar", /foobar/g, true, true)).toEqual([]);
  });

  it.each([
    ["foo\u2028bar", "foo bar"],
    ["foo\u2028bar", "foobar"],
    ["foo-\u2028bar", "foobar"],
  ])("supplements an older Rust index for %j (#4251)", async (text, query) => {
    const result = await searchWithRustIndex(
      mockPdfiumForText(text),
      1,
      mockCoreReturning([]),
      1,
      [page0],
      new Set([0]),
      () => undefined,
      query,
      { wholeWord: true },
    );
    expect(result.matches).toHaveLength(1);
    if (text.includes("-")) {
      expect(findCrossLineRanges(text, /foo|bar/g, false, true)).toEqual([]);
    }
  });

  it("preserves inline hyphens and hyphens followed by whitespace", () => {
    expect(findCrossLineRanges("well-known foo-\n bar", /wellknown|foobar/gi)).toEqual([]);
    expect(buildLineBreakCollapsed("well-known").text).toBe("well-known");
  });

  it("matches cross-line phrases with wholeWord enabled and enforces word boundaries", async () => {
    const raw =
      "hello\r\nworld hello\nworld hello \r\nworld hello\r\n world xhello\r\nworld hello\r\nworldx con\u0002tract\r\nlaw";
    expect(buildLineBreakSpaced("hello\r\nworld").text).toBe("hello world");

    const ranges = findCrossLineRanges(raw, /hello world/gi, true, true);
    expect(ranges.map((r) => raw.slice(r.start, r.start + r.length))).toEqual([
      "hello\r\nworld",
      "hello\nworld",
      "hello \r\nworld",
      "hello\r\n world",
    ]);

    // Simulate prebuilt vellum_core.wasm returning [] for cross-line phrase & U+0002 hyphen.
    const pdfium = mockPdfiumForText(raw);
    const core = mockCoreReturning([]);
    const phraseResult = await searchWithRustIndex(
      pdfium,
      1,
      core,
      1,
      [page0],
      new Set(),
      () => undefined,
      "hello world",
      { wholeWord: true },
    );
    expect(phraseResult.matches).toHaveLength(4);

    const hyphenResult = await searchWithRustIndex(
      pdfium,
      1,
      core,
      1,
      [page0],
      new Set(),
      () => undefined,
      "contract",
      { wholeWord: true },
    );
    expect(hyphenResult.matches).toHaveLength(1);

    const hyphenPhraseResult = await searchWithRustIndex(
      pdfium,
      1,
      core,
      1,
      [page0],
      new Set(),
      () => undefined,
      "contract law",
      { wholeWord: true },
    );
    expect(hyphenPhraseResult.matches).toHaveLength(1);
  });

  it("normalizes PDFium U+0002 soft-hyphen marker to U+00AD in extractPageText without shifting offsets", () => {
    const raw = "con\u0002tract";
    const content = extractPageText(mockPdfiumForText(raw), 1, 0, 612, 792);
    expect(content.fullText).toBe("con\u00adtract");
    expect(content.fullText.length).toBe(raw.length);
    expect(content.fullText).not.toContain("\u0002");
  });
});

describe("Phase 96-4: logical search index clearing (#1310)", () => {
  function createMockEngine(initialText: string) {
    const state = {
      text: initialText,
      indexed: new Set<number>(),
      clearCalls: 0,
      annotations: [] as string[],
    };
    const adapter: DocumentAdapter = {
      id: "pdf-mock",
      canHandle: () => true,
      load: async () => ({
        title: "synthetic.pdf",
        mimeType: "application/pdf",
        pageCount: 3,
        pages: [0, 1, 2].map((i) => ({ pageIndex: i, width: 612, height: 792, rotation: 0 })),
        outline: [],
      }),
      renderPage: async () => undefined,
      rotatePage: async (pageIndex, deltaDegrees) => ({
        title: "synthetic.pdf",
        mimeType: "application/pdf",
        pageCount: 3,
        pages: [0, 1, 2].map((i) => ({
          pageIndex: i,
          width: 612,
          height: 792,
          rotation: (i === pageIndex ? deltaDegrees : 0) as 0 | 90 | 180 | 270,
        })),
        outline: [],
      }),
      addAnnotation: async (a) => {
        state.annotations.push(a.id);
        return a.id;
      },
      search: async (q) => {
        if (!state.indexed.has(0)) state.indexed.add(0);
        const found = state.text.toLowerCase().includes(q.toLowerCase());
        return {
          query: q,
          matches: found
            ? [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.03 }] }]
            : [],
        };
      },
      clearSearchIndex: async () => {
        state.clearCalls += 1;
        state.indexed.clear();
      },
      dispose: () => undefined,
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    return { engine, state };
  }

  it("throws DOCUMENT_NOT_LOADED when unloaded, preserves position/dirty, supports repeated clears and edits", async () => {
    const a = createMockEngine("alpha synthetic token");
    const b = createMockEngine("alpha synthetic token");

    await expect(a.engine.clearSearchIndex()).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });

    await a.engine.load(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]));
    await b.engine.load(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]));

    a.engine.setCurrentPage(2);
    a.engine.setZoom(1.5);
    await a.engine.rotatePage(0, 90);
    await a.engine.addAnnotation({
      id: "note-1",
      pageIndex: 1,
      rect: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 },
      color: { r: 255, g: 238, b: 88, a: 255 },
      author: "synthetic",
      createdAt: "2026-01-01T00:00:00Z",
      kind: { type: "note", contents: "synthetic note" },
    });
    expect(a.engine.isDocumentDirty()).toBe(true);
    expect(a.state.annotations).toEqual(["note-1"]);

    // Search populates index in both independent viewers.
    expect((await a.engine.search("alpha")).matches).toHaveLength(1);
    expect((await b.engine.search("alpha")).matches).toHaveLength(1);
    expect(a.state.indexed.size).toBe(1);
    expect(b.state.indexed.size).toBe(1);

    // Repeated clear on A leaves B untouched and preserves A's page, zoom, and dirty state.
    await a.engine.clearSearchIndex();
    await a.engine.clearSearchIndex();
    expect(a.state.clearCalls).toBe(2);
    expect(a.state.indexed.size).toBe(0);
    expect(b.state.indexed.size).toBe(1);
    expect(b.state.clearCalls).toBe(0);
    expect(a.engine.getState().currentPage).toBe(2);
    expect(a.engine.getState().zoom).toBe(1.5);
    expect(a.engine.isDocumentDirty()).toBe(true);
    expect(a.state.annotations).toEqual(["note-1"]);
    expect(a.engine.getState().loaded).toBe(true);

    // Re-search re-indexes current document content (including page edit between searches).
    a.state.text = "beta updated synthetic token";
    expect((await a.engine.search("alpha")).matches).toHaveLength(0);
    expect((await a.engine.search("beta")).matches).toHaveLength(1);
    expect(a.state.indexed.size).toBe(1);
    expect((await b.engine.search("alpha")).matches).toHaveLength(1);

    a.engine.clear();
    await expect(a.engine.clearSearchIndex()).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });
  });
});
