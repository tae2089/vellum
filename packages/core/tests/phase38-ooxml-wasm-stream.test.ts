import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  getOfficeWasmModule,
  type OoxmlWasmExports,
  parseDocxStreamWithWasm,
  parsePptxSlideWithWasm,
  parseXlsxWorkbookWithWasm,
  runOoxmlWithWasmFallback,
  setOfficeWasmModule,
  shouldUseOoxmlWasm,
} from "../src/worker/office-wasm-bridge.js";

function createMockWasmModule(overrides?: Partial<OoxmlWasmExports>): OoxmlWasmExports {
  const heap = new Uint8Array(256 * 1024);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let cursor = 16;
  const allocs = new Map<number, string>();
  const freed: number[] = [];

  const mod: OoxmlWasmExports = {
    // biome-ignore lint/style/useNamingConvention: Emscripten WASM linear heap symbol
    HEAPU8: heap,
    _malloc: (size: number) => {
      const ptr = cursor;
      cursor += size + 8;
      return ptr;
    },
    _free: (ptr: number) => {
      freed.push(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
    UTF8ToString: (ptr: number) => {
      const stored = allocs.get(ptr);
      if (stored !== undefined) return stored;
      let end = ptr;
      while (end < heap.byteLength && heap[end] !== 0) end++;
      return decoder.decode(heap.subarray(ptr, end));
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_string: (ptr: number) => {
      allocs.delete(ptr);
      freed.push(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_xlsx_workbook: (_bytesPtr: number, _bytesLen: number, namePtr: number) => {
      const name = mod.UTF8ToString(namePtr);
      const ptr = cursor;
      cursor += 16;
      allocs.set(
        ptr,
        JSON.stringify({
          ok: true,
          workbook: {
            title: name,
            sheets: [],
            hiddenSummary: { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 },
          },
        }),
      );
      return ptr;
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_docx_stream_xml: (titlePtr: number) => {
      const title = mod.UTF8ToString(titlePtr);
      const ptr = cursor;
      cursor += 16;
      allocs.set(
        ptr,
        JSON.stringify({
          title,
          blocks: [
            {
              kind: "paragraph",
              runs: [
                {
                  text: "본문",
                  style: { bold: true, italic: false, underline: false, strike: false },
                },
              ],
              headingLevel: 1,
              align: "left",
              imageRefs: [],
            },
          ],
          truncated: false,
        }),
      );
      return ptr;
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_pptx_slide_xml: (slideIndex: number) => {
      const ptr = cursor;
      cursor += 16;
      allocs.set(
        ptr,
        JSON.stringify({
          slideIndex,
          textBoxes: [{ x: 10, y: 20, width: 100, height: 40, paragraphs: ["제목"] }],
          tables: [],
          images: [],
        }),
      );
      return ptr;
    },
    ...overrides,
  };
  void encoder;
  return mod;
}

describe("Phase 38: Office Worker ↔ vellum_core.wasm OOXML bridge", () => {
  it("routes small payloads to TS fallback and large payloads to WASM", () => {
    const mod = createMockWasmModule();
    setOfficeWasmModule(mod);
    try {
      expect(getOfficeWasmModule()).toBe(mod);
      expect(shouldUseOoxmlWasm("<a/>")).toBe(false);
      const large = `<x>${"가".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES / 2)}</x>`;
      expect(shouldUseOoxmlWasm(large)).toBe(true);

      const smallRes = runOoxmlWithWasmFallback(
        "<small/>",
        () => "wasm-val",
        () => "ts-val",
      );
      expect(smallRes).toEqual({ source: "ts-fallback", data: "ts-val" });

      const largeRes = runOoxmlWithWasmFallback(
        large,
        () => "wasm-val",
        () => "ts-val",
      );
      expect(largeRes).toEqual({ source: "wasm", data: "wasm-val" });
    } finally {
      setOfficeWasmModule(null);
    }
  });

  it("roundtrips XLSX workbook, DOCX stream, and PPTX slide through checkedMalloc", () => {
    const freeSpy = vi.fn();
    const freeStrSpy = vi.fn();
    const base = createMockWasmModule();
    const mod = createMockWasmModule({
      _free: (ptr: number) => {
        freeSpy(ptr);
        base._free(ptr);
      },
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_free_string: (ptr: number) => {
        freeStrSpy(ptr);
        base._vellum_rs_free_string(ptr);
      },
    });

    const wb = parseXlsxWorkbookWithWasm(new Uint8Array([80, 75]), "book.xlsx", undefined, mod);
    expect(wb?.ok).toBe(true);

    const doc = parseDocxStreamWithWasm("spec.docx", "<w:document/>", mod);
    expect(doc?.title).toBe("spec.docx");
    expect(doc?.blocks[0]?.kind).toBe("paragraph");

    const slide = parsePptxSlideWithWasm(2, "<p:sld/>", mod);
    expect(slide?.slideIndex).toBe(2);
    expect(slide?.textBoxes[0]?.paragraphs).toEqual(["제목"]);

    expect(freeSpy).toHaveBeenCalledTimes(5);
    expect(freeStrSpy).toHaveBeenCalledTimes(3);
  });

  it("falls back safely to TS parser when WASM returns null or throws or malloc fails", () => {
    const large = "a".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES);

    const nullMod = createMockWasmModule({
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_parse_pptx_slide_xml: () => 0,
    });
    const nullRes = runOoxmlWithWasmFallback(
      large,
      (m) => parsePptxSlideWithWasm(0, large, m),
      () => ({ slideIndex: 0, textBoxes: [], tables: [], images: [] }),
      { module: nullMod },
    );
    expect(nullRes.source).toBe("ts-fallback");
    expect(nullRes.error).toContain("null");

    const oomMod = createMockWasmModule({ _malloc: () => 0 });
    const oomRes = runOoxmlWithWasmFallback(
      large,
      (m) => parsePptxSlideWithWasm(0, large, m),
      () => ({ slideIndex: 0, textBoxes: [], tables: [], images: [] }),
      { module: oomMod },
    );
    expect(oomRes.source).toBe("ts-fallback");
    expect(oomRes.error).toContain("allocation failed");
  });
});
