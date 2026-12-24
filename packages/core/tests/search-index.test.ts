import { describe, expect, it, vi } from "vitest";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import {
  clearSearchIndex,
  createSearchIndex,
  destroySearchIndex,
  querySearchIndex,
  setSearchIndexPage,
} from "../src/worker/search-index-bridge.js";

describe("search-index-bridge", () => {
  it("serializes query options and decodes Rust TextMatchRange JSON", () => {
    const mem = new Uint8Array(4096);
    let nextPtr = 32;
    const decoder = new TextDecoder("utf-8");
    let capturedQuery = "";
    let capturedText = "";
    const resultJson = JSON.stringify([
      { pageIndex: 1, startChar: 5, charLen: 10, snippet: "test 2026-12-24" },
    ]);

    // biome-ignore-start lint/style/useNamingConvention: Mock Rust Emscripten C ABI symbols
    const core = {
      HEAPU8: mem,
      _malloc: (size: number) => {
        const ptr = nextPtr;
        nextPtr += size + 8;
        return ptr;
      },
      _free: vi.fn(),
      _vellum_rs_free_string: vi.fn(),
      _vellum_rs_index_create: vi.fn(() => 42),
      _vellum_rs_index_destroy: vi.fn(),
      _vellum_rs_index_clear: vi.fn(),
      _vellum_rs_index_set_page: vi.fn((_h: number, _p: number, ptr: number) => {
        let end = ptr;
        while (mem[end] !== 0) end++;
        capturedText = decoder.decode(mem.subarray(ptr, end));
        return 1;
      }),
      _vellum_rs_index_search_json: vi.fn((_h: number, ptr: number) => {
        let end = ptr;
        while (mem[end] !== 0) end++;
        capturedQuery = decoder.decode(mem.subarray(ptr, end));
        return 900;
      }),
      UTF8ToString: () => resultJson,
    } as unknown as VellumCoreModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock Rust Emscripten C ABI symbols

    const handle = createSearchIndex(core);
    expect(handle).toBe(42);
    expect(setSearchIndexPage(core, handle, 1, "한글 문서 2026-12-24")).toBe(true);
    expect(capturedText).toBe("한글 문서 2026-12-24");

    const hits = querySearchIndex(core, handle, "\\d\\d\\d\\d-\\d\\d-\\d\\d", {
      regex: true,
      wholeWord: true,
      caseSensitive: false,
    });
    expect(JSON.parse(capturedQuery)).toEqual({
      query: "\\d\\d\\d\\d-\\d\\d-\\d\\d",
      caseSensitive: false,
      wholeWord: true,
      regex: true,
    });
    expect(hits).toEqual([{ pageIndex: 1, startChar: 5, charLen: 10, snippet: "test 2026-12-24" }]);

    clearSearchIndex(core, handle);
    destroySearchIndex(core, handle);
    expect(core._vellum_rs_index_clear).toHaveBeenCalledWith(42);
    expect(core._vellum_rs_index_destroy).toHaveBeenCalledWith(42);
  });
});
