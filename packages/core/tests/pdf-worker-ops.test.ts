import { describe, expect, it, vi } from "vitest";
import { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";

function createSearchRuntimeHarness() {
  const mem = new ArrayBuffer(64 * 1024);
  const heapU8 = new Uint8Array(mem);
  const heapF64 = new Float64Array(mem);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let nextPtr = 64;

  let pageTexts = ["alpha unique", "beta second"];
  const indexPages = new Map<number, string>();

  const writeStr = (str: string): number => {
    const bytes = encoder.encode(str);
    const ptr = nextPtr;
    heapU8.set(bytes, ptr);
    heapU8[ptr + bytes.byteLength] = 0;
    nextPtr += bytes.byteLength + 1;
    return ptr;
  };

  const readStr = (ptr: number): string => {
    let end = ptr;
    while (end < heapU8.length && heapU8[end] !== 0) end++;
    return decoder.decode(heapU8.subarray(ptr, end));
  };

  // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
  const pdfium = {
    HEAPU8: heapU8,
    HEAPF64: heapF64,
    _malloc: (size: number) => {
      const ptr = (nextPtr + 7) & ~7;
      nextPtr = ptr + size;
      return ptr;
    },
    _free: () => undefined,
    _FPDF_GetPageCount: () => pageTexts.length,
    _FPDF_GetPageSizeByIndex: (_doc: number, _idx: number, wPtr: number, hPtr: number) => {
      heapF64[wPtr >> 3] = 612;
      heapF64[hPtr >> 3] = 792;
      return 1;
    },
    _FPDF_LoadPage: (_doc: number, idx: number) => idx + 1,
    _FPDF_ClosePage: () => undefined,
    _FPDFPage_GetRotation: () => 0,
    _FPDFBookmark_GetFirstChild: () => 0,
    _FPDFText_LoadPage: (pageHandle: number) => pageHandle * 10,
    _FPDFText_ClosePage: () => undefined,
    _FPDFText_CountChars: (textPage: number) => {
      const idx = textPage / 10 - 1;
      return (pageTexts[idx] ?? "").length;
    },
    _FPDFText_GetUnicode: (textPage: number, charIdx: number) => {
      const idx = textPage / 10 - 1;
      return (pageTexts[idx] ?? "").charCodeAt(charIdx);
    },
    _FPDFText_GetFontSize: () => 12,
    _FPDFText_CountRects: () => 1,
    _FPDFText_GetRect: (_tp: number, _i: number, l: number, t: number, r: number, b: number) => {
      heapF64[l >> 3] = 10;
      heapF64[t >> 3] = 720;
      heapF64[r >> 3] = 60;
      heapF64[b >> 3] = 700;
      return 1;
    },
    _FPDFText_GetCharBox: (
      _tp: number,
      charIdx: number,
      l: number,
      r: number,
      b: number,
      t: number,
    ) => {
      heapF64[l >> 3] = 10 + charIdx * 5;
      heapF64[r >> 3] = 15 + charIdx * 5;
      heapF64[b >> 3] = 700;
      heapF64[t >> 3] = 720;
      return 1;
    },
  } as unknown as PdfiumModule;

  const core = {
    HEAPU8: heapU8,
    _malloc: (size: number) => {
      const ptr = nextPtr;
      nextPtr += size;
      return ptr;
    },
    _free: () => undefined,
    _vellum_rs_free_string: () => undefined,
    _vellum_rs_index_create: () => 1,
    _vellum_rs_index_destroy: () => undefined,
    _vellum_rs_index_clear: vi.fn(() => {
      indexPages.clear();
    }),
    _vellum_rs_index_set_page: (_handle: number, pageIndex: number, textPtr: number) => {
      indexPages.set(pageIndex, readStr(textPtr));
      return 1;
    },
    _vellum_rs_index_search_json: (_handle: number, queryJsonPtr: number) => {
      const { query, wholeWord, regex } = JSON.parse(readStr(queryJsonPtr)) as {
        query: string;
        wholeWord: boolean;
        regex: boolean;
      };
      const hits: Array<{
        pageIndex: number;
        startChar: number;
        charLen: number;
        snippet: string;
      }> = [];
      const pattern = regex
        ? new RegExp(query, "g")
        : new RegExp(wholeWord ? `\\b${query}\\b` : query, "g");
      for (const [pageIndex, text] of indexPages.entries()) {
        for (const m of text.matchAll(pattern)) {
          hits.push({
            pageIndex,
            startChar: m.index ?? 0,
            charLen: m[0].length,
            snippet: m[0],
          });
        }
      }
      return writeStr(JSON.stringify(hits));
    },
    UTF8ToString: readStr,
  } as unknown as VellumCoreModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols

  const runtime = new PdfiumRuntime() as unknown as PdfiumRuntime & {
    pdfium: PdfiumModule;
    core: VellumCoreModule;
    docHandle: number;
    searchIndexHandle: number;
    pages: Array<{ pageIndex: number; width: number; height: number; rotation: 0 }>;
  };
  runtime.pdfium = pdfium;
  runtime.core = core;
  runtime.docHandle = 1;
  runtime.searchIndexHandle = 1;
  runtime.refreshDocumentInfo();

  return {
    runtime,
    core,
    setPageTexts: (next: string[]) => {
      pageTexts = next;
    },
  };
}

describe("PdfiumRuntime search index invalidation (#171, #172)", () => {
  it("discards stale regex ranges before accessing PDFium after an edit (#1484)", async () => {
    const { runtime } = createSearchRuntimeHarness();
    const pending = runtime.search("beta", { regex: true });
    runtime.invalidateSearchIndex([1]);
    await expect(pending).rejects.toMatchObject({ code: "SEARCH_FAILED" });
    const retry = await runtime.search("beta", { regex: true });
    expect(retry.matches.map((m) => m.pageIndex)).toEqual([1]);
  });

  it("re-indexes pages after invalidation on page delete/move (#171)", async () => {
    const { runtime, core, setPageTexts } = createSearchRuntimeHarness();

    const before = await runtime.search("beta", { wholeWord: true });
    expect(before.matches.map((m) => m.pageIndex)).toEqual([1]);

    // Simulate deleting page 0 ("alpha unique") -> "beta second" moves to page 0
    setPageTexts(["beta second"]);
    runtime.invalidateSearchIndex();
    runtime.refreshDocumentInfo();

    expect(core._vellum_rs_index_clear).toHaveBeenCalledTimes(1);
    const afterWhole = await runtime.search("beta", { wholeWord: true });
    expect(afterWhole.matches.map((m) => m.pageIndex)).toEqual([0]);

    const afterRegex = await runtime.search("beta\\s+second", { regex: true });
    expect(afterRegex.matches.map((m) => m.pageIndex)).toEqual([0]);
    expect((await runtime.search("alpha", { wholeWord: true })).matches).toEqual([]);
  });

  it("clears stale page index after redaction so redacted words are not matched (#172)", async () => {
    const { runtime, setPageTexts } = createSearchRuntimeHarness();

    expect((await runtime.search("unique", { wholeWord: true })).matches).toHaveLength(1);

    // Simulate redaction removing "unique" from page 0 while keeping "alpha"
    setPageTexts(["alpha       ", "beta second"]);
    runtime.invalidateSearchIndex([0]);

    expect((await runtime.search("unique", { wholeWord: true })).matches).toEqual([]);
    expect((await runtime.search("unique", { regex: true })).matches).toEqual([]);
    expect(
      (await runtime.search("alpha", { wholeWord: true })).matches.map((m) => m.pageIndex),
    ).toEqual([0]);
  });
});
