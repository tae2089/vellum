import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  getOfficeWasmModule,
  type OoxmlWasmExports,
  parseXlsxWorkbookWithWasm,
  runOoxmlWithWasmFallback,
  setOfficeWasmModule,
  shouldUseOoxmlWasm,
} from "../src/worker/office-wasm-bridge.js";
import { xlsxFrame } from "./helpers/wasm-frames.js";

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
    _vellum_rs_free_bytes: () => {},
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_xlsx_workbook_bin: (_bytesPtr, _bytesLen, namePtr, _opts, lengthPtr) => {
      const frame = xlsxFrame({
        ok: true,
        title: mod.UTF8ToString(namePtr),
        hiddenSummary: { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 },
        styles: [],
        runsTable: [],
        sheets: [],
      });
      const ptr = Math.ceil(cursor / 8) * 8;
      cursor = ptr + frame.length;
      mod.HEAPU8.set(frame, ptr);
      new DataView(mod.HEAPU8.buffer).setUint32(lengthPtr, frame.length, true);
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

  it("roundtrips XLSX workbook through checkedMalloc", () => {
    const freeSpy = vi.fn();
    const freeBytesSpy = vi.fn();
    const base = createMockWasmModule();
    const mod = createMockWasmModule({
      _free: (ptr: number) => {
        freeSpy(ptr);
        base._free(ptr);
      },
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_free_bytes: freeBytesSpy,
    });

    const wb = parseXlsxWorkbookWithWasm(new Uint8Array([80, 75]), "book.xlsx", undefined, mod);
    expect(wb?.ok).toBe(true);

    expect(freeSpy).toHaveBeenCalledTimes(3);
    expect(freeBytesSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back safely when WASM returns null or malloc fails", () => {
    const large = "a".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES);

    const nullMod = createMockWasmModule({
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_parse_xlsx_workbook_bin: () => 0,
    });
    const nullRes = runOoxmlWithWasmFallback(
      large,
      (m) => parseXlsxWorkbookWithWasm(new Uint8Array([80, 75]), "a.xlsx", undefined, m),
      () => ({ ok: true as const, workbook: { title: "fallback", sheets: [] } }),
      { module: nullMod },
    );
    expect(nullRes.source).toBe("ts-fallback");
    expect(nullRes.error).toContain("null");

    const oomMod = createMockWasmModule({ _malloc: () => 0 });
    const oomRes = runOoxmlWithWasmFallback(
      large,
      (m) => parseXlsxWorkbookWithWasm(new Uint8Array([80, 75]), "a.xlsx", undefined, m),
      () => ({ ok: true as const, workbook: { title: "fallback", sheets: [] } }),
      { module: oomMod },
    );
    expect(oomRes.source).toBe("ts-fallback");
    expect(oomRes.error).toContain("allocation failed");
  });
});
