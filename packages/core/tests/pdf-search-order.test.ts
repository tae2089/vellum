import { describe, expect, it } from "vitest";
import type { PageInfo, SearchResult } from "../src/types.js";
import { searchDocument } from "../src/worker/pdfium-search.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { searchWithRustIndex } from "../src/worker/search-index-bridge.js";

const query = "계약서";
const raw = "계약\r\n서 계약서 계-\n약서 계약서";
const pages: PageInfo[] = [0, 1].map((pageIndex) => ({
  pageIndex,
  width: 128,
  height: 128,
  rotation: 0,
}));

function pdfiumForPage(): PdfiumModule {
  const memory = new ArrayBuffer(4096);
  const doubles = new Float64Array(memory);
  let ptr = 64;
  // PDFium already found one of the two ranges that the collapsed pass will find.
  const native = [
    { start: 6, count: 3 },
    { start: 10, count: 5 },
    { start: 16, count: 3 },
  ];
  let hit = -1;
  let offset = 0;
  // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
  return {
    HEAPU8: new Uint8Array(memory),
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
    _FPDFText_FindStart: () => {
      hit = -1;
      return 1;
    },
    _FPDFText_FindNext: () => Number(++hit < native.length),
    _FPDFText_GetSchResultIndex: () => native[hit].start,
    _FPDFText_GetSchCount: () => native[hit].count,
    _FPDFText_FindClose: () => undefined,
    _FPDFText_CountRects: (_text: number, start: number, count: number) => {
      offset = start;
      return raw.slice(start, start + count).includes("\n") ? 2 : 1;
    },
    _FPDFText_GetRect: (
      _text: number,
      line: number,
      l: number,
      t: number,
      r: number,
      b: number,
    ) => {
      // Reverse visual order so sorting rectangles by position cannot pass this test.
      doubles[l >> 3] = 96 - offset;
      doubles[r >> 3] = 104 - offset;
      doubles[t >> 3] = 64 + offset - line * 16;
      doubles[b >> 3] = 56 + offset - line * 16;
      return 1;
    },
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
}

function positions(result: SearchResult) {
  return result.matches.map(({ pageIndex, rects }) => ({
    pageIndex,
    start: 96 - rects[0].left * pages[pageIndex].width,
    lines: rects.length,
  }));
}

const firstPage = [
  { pageIndex: 0, start: 0, lines: 2 },
  { pageIndex: 0, start: 6, lines: 1 },
  { pageIndex: 0, start: 10, lines: 2 },
  { pageIndex: 0, start: 16, lines: 1 },
];

describe("PDF search order in original page text (#1541)", () => {
  it("interleaves native hits with CRLF and hyphenated hits without repeating a range", () => {
    const result = searchDocument(pdfiumForPage(), 1, [pages[0]], query);
    expect(positions(result)).toEqual(firstPage);
  });

  it("merges raw and collapsed regex matches at their original UTF-16 positions", async () => {
    const result = await searchWithRustIndex(
      pdfiumForPage(),
      1,
      {} as VellumCoreModule,
      0,
      [pages[0]],
      new Set(),
      () => undefined,
      "계약\\s*서",
      { regex: true },
    );
    expect(positions(result)).toEqual(firstPage);
  });

  it("normalizes unsorted and repeated ranges from older Rust WASM, keeping distinct pages", async () => {
    const hits = [
      { pageIndex: 1, startChar: 6, charLen: 3 },
      { pageIndex: 0, startChar: 16, charLen: 3 },
      { pageIndex: 0, startChar: 6, charLen: 3 },
      { pageIndex: 0, startChar: 0, charLen: 5 },
      { pageIndex: 0, startChar: 10, charLen: 5 },
      { pageIndex: 0, startChar: 6, charLen: 3 },
    ];
    // biome-ignore-start lint/style/useNamingConvention: External WASM ABI symbols
    const core = {
      HEAPU8: new Uint8Array(1024),
      _malloc: () => 64,
      _free: () => undefined,
      _vellum_rs_index_search_json: () => 256,
      _vellum_rs_free_string: () => undefined,
      UTF8ToString: () => JSON.stringify(hits),
    } as unknown as VellumCoreModule;
    // biome-ignore-end lint/style/useNamingConvention: External WASM ABI symbols
    const result = await searchWithRustIndex(
      pdfiumForPage(),
      1,
      core,
      1,
      pages,
      new Set([0, 1]),
      () => undefined,
      query,
      { wholeWord: true },
    );
    expect(positions(result)).toEqual([...firstPage, { pageIndex: 1, start: 6, lines: 1 }]);
  });
});
