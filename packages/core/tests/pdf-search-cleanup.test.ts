import { describe, expect, it, vi } from "vitest";
import type { PageInfo } from "../src/types.js";
import {
  collectCharRangesRectsForPage,
  readPageTextString,
  searchDocument,
} from "../src/worker/pdfium-search.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { querySearchIndex, setSearchIndexPage } from "../src/worker/search-index-bridge.js";

const page: PageInfo = { pageIndex: 0, width: 100, height: 100, rotation: 0 };
const query = "검색";
const ranges = [{ startIndex: 0, count: query.length }];
const allocationError = expect.objectContaining({ code: "RENDER_FAILED" });

// biome-ignore-start lint/style/useNamingConvention: Mock PDFium and Rust WASM ABI symbols
function memory(failAt: number) {
  const heap = new Uint8Array(4096).fill(0xff);
  let attempt = 0;
  let next = 64;
  const allocated: number[] = [];
  const freed: number[] = [];
  return {
    mod: {
      HEAPU8: heap,
      _malloc(size: number) {
        if (++attempt === failAt) return 0;
        const ptr = next;
        next += Math.ceil(size / 8) * 8;
        allocated.push(ptr);
        return ptr;
      },
      _free(ptr: number) {
        freed.push(ptr);
      },
    },
    verify(count: number) {
      expect(allocated).toHaveLength(count);
      expect(freed.slice().sort((a, b) => a - b)).toEqual(allocated);
      allocated.length = 0;
      freed.length = 0;
    },
  };
}

const pageHandle = 10;
const textHandle = 20;
const findHandle = 30;
const allClosed = [findHandle, textHandle, pageHandle];
const pageClosed = [textHandle, pageHandle];

function searchFixture(failAt = 0) {
  const buffers = memory(failAt);
  const heap = buffers.mod.HEAPU8;
  const view = new DataView(heap.buffer);
  const closed: number[] = [];
  let hit = false;
  const mod = {
    ...buffers.mod,
    HEAPF64: new Float64Array(heap.buffer),
    HEAP32: new Int32Array(heap.buffer),
    _FPDF_LoadPage: vi.fn(() => pageHandle),
    _FPDFText_LoadPage: vi.fn(() => textHandle),
    _FPDFText_FindStart: vi.fn((_text: number, ptr: number) => {
      const encoded = heap.subarray(ptr, ptr + (query.length + 1) * 2);
      expect(new TextDecoder("utf-16le").decode(encoded)).toBe(`${query}\0`);
      hit = false;
      return findHandle;
    }),
    _FPDFText_FindNext: vi.fn(() => {
      if (hit) return 0;
      hit = true;
      return 1;
    }),
    _FPDFText_GetSchResultIndex: () => 0,
    _FPDFText_GetSchCount: () => query.length,
    _FPDFText_FindClose: (handle: number) => closed.push(handle),
    _FPDFText_ClosePage: (handle: number) => closed.push(handle),
    _FPDF_ClosePage: (handle: number) => closed.push(handle),
    _FPDFText_CountChars: () => query.length,
    _FPDFText_GetText: (_text: number, _start: number, count: number, ptr: number) => {
      for (let i = 0; i < count; i++) view.setUint16(ptr + 2 * i, query.charCodeAt(i), true);
      view.setUint16(ptr + 2 * count, 0, true);
      return count + 1;
    },
    _FPDFText_CountRects: () => 1,
    _FPDFText_GetRect: (_text: number, _index: number, ptr: number) => {
      mod.HEAPF64.set([10, 80, 40, 70], ptr >> 3);
      return 1;
    },
    // Exercise the optional projection buffer and let PDFium fall back to page dimensions.
    _FPDF_PageToDevice: () => 0,
  };
  const pdfium = mod as unknown as PdfiumModule;
  function verify(count: number, handles: number[]) {
    buffers.verify(count);
    expect(closed).toEqual(handles);
    closed.length = 0;
  }
  const search = () => searchDocument(pdfium, 1, [page], query);
  return {
    mod,
    pdfium,
    search,
    verify,
    retry() {
      expect(search()).toEqual({
        query,
        matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }] }],
      });
      verify(4, allClosed);
    },
  };
}

describe("PDF search resource lifetime (#1406)", () => {
  it.each([
    { stage: "query", failAt: 1, handles: [] },
    { stage: "match rectangle", failAt: 2, handles: [] },
    { stage: "bulk text", failAt: 3, handles: allClosed },
    { stage: "page coordinates", failAt: 4, handles: allClosed },
  ])("releases native search resources on a failed $stage allocation", ({ failAt, handles }) => {
    const fixture = searchFixture(failAt);
    expect(fixture.search).toThrow(allocationError);
    fixture.verify(failAt - 1, handles);
    fixture.retry();
  });

  it.each([
    { method: "_FPDFText_LoadPage", handles: [pageHandle] },
    { method: "_FPDFText_FindStart", handles: pageClosed },
    { method: "_FPDFText_FindNext", handles: allClosed },
  ] as const)("closes only acquired handles when $method throws", ({ method, handles }) => {
    const fixture = searchFixture();
    fixture.mod[method].mockImplementationOnce(() => {
      throw new Error("Search interrupted");
    });
    expect(fixture.search).toThrow("Search interrupted");
    fixture.verify(2, [...handles]);
    fixture.retry();
  });

  it("keeps empty results for missing handles and never closes a null handle", () => {
    const fixture = searchFixture();
    fixture.mod._FPDF_LoadPage.mockReturnValueOnce(0);
    expect(readPageTextString(fixture.pdfium, 1, 0)).toBe("");
    fixture.verify(0, []);
    fixture.mod._FPDFText_LoadPage.mockReturnValueOnce(0);
    const groups = collectCharRangesRectsForPage(fixture.pdfium, 1, page, ranges);
    expect(groups).toEqual([[]]);
    fixture.verify(0, [pageHandle]);
    fixture.mod._FPDFText_FindStart.mockReturnValueOnce(0);
    expect(fixture.search().matches).toEqual([]);
    fixture.verify(3, pageClosed);
    fixture.retry();
  });

  it("closes text and page handles on a failed regex text allocation", () => {
    const fixture = searchFixture(1);
    const read = () => readPageTextString(fixture.pdfium, 1, 0);
    expect(read).toThrow(allocationError);
    fixture.verify(0, pageClosed);
    expect(read()).toBe(query);
    fixture.verify(1, pageClosed);
  });

  it.each([1, 2])("closes indexed search handles on failed allocation %i", (failAt) => {
    const fixture = searchFixture(failAt);
    const collect = () => collectCharRangesRectsForPage(fixture.pdfium, 1, page, ranges);
    expect(collect).toThrow(allocationError);
    fixture.verify(failAt - 1, pageClosed);
    expect(collect()[0]).toHaveLength(1);
    fixture.verify(2, pageClosed);
  });

  it("releases the rectangle before returning from a cancelled search", () => {
    const fixture = searchFixture();
    expect(() =>
      collectCharRangesRectsForPage(fixture.pdfium, 1, page, ranges, () => {
        throw new Error("Cancelled");
      }),
    ).toThrow("Cancelled");
    fixture.verify(1, pageClosed);
    fixture.retry();
  });

  it("propagates a failed index query allocation and retries on the same module", () => {
    const buffers = memory(1);
    const search = vi.fn(() => 0);
    const core = {
      ...buffers.mod,
      _vellum_rs_index_search_json: search,
    } as unknown as VellumCoreModule;
    expect(() => querySearchIndex(core, 1, query)).toThrow(allocationError);
    expect(search).not.toHaveBeenCalled();
    buffers.verify(0);
    expect(querySearchIndex(core, 1, query)).toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    buffers.verify(1);
  });

  it("releases Rust index output separately from temporary UTF-8 inputs", () => {
    const buffers = memory(1);
    const hit = { pageIndex: 0, startChar: 0, charLen: query.length, snippet: query };
    const freeString = vi.fn();
    const core = {
      ...buffers.mod,
      _vellum_rs_index_set_page: () => 1,
      _vellum_rs_index_search_json: () => 2048,
      _vellum_rs_free_string: freeString,
      UTF8ToString: vi
        .fn(() => JSON.stringify([hit]))
        .mockImplementationOnce(() => {
          throw new Error("Read interrupted");
        }),
    } as unknown as VellumCoreModule;
    expect(() => setSearchIndexPage(core, 1, 0, query)).toThrow(allocationError);
    buffers.verify(0);
    expect(setSearchIndexPage(core, 1, 0, query)).toBe(true);
    buffers.verify(1);
    expect(querySearchIndex(core, 1, query)).toEqual([]);
    buffers.verify(1);
    expect(freeString.mock.calls).toEqual([[2048]]);
    expect(querySearchIndex(core, 1, query)).toEqual([hit]);
    buffers.verify(1);
    expect(freeString.mock.calls).toEqual([[2048], [2048]]);
  });
});
// biome-ignore-end lint/style/useNamingConvention: Mock PDFium and Rust WASM ABI symbols
