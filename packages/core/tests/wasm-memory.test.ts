import { describe, expect, it, vi } from "vitest";
import { allocUtf8Checked, checkedMalloc } from "../src/worker/wasm-memory.js";

// biome-ignore-start lint/style/useNamingConvention: Mock Emscripten WASM heap symbol
describe("wasm-memory checked allocations (#231)", () => {
  it("throws VellumError when _malloc returns 0 without writing to heap index 0", () => {
    const heap = new Uint8Array(64).fill(0xaa);
    const mod = {
      _malloc: vi.fn(() => 0),
      HEAPU8: heap,
    };

    expect(() => checkedMalloc(mod, 16, "test buffer")).toThrow(/allocation failed/i);
    expect(() => allocUtf8Checked(mod, "secret", "test string")).toThrow(/allocation failed/i);
    expect(heap[0]).toBe(0xaa);
  });

  it("rejects invalid allocation sizes before calling _malloc", () => {
    const mod = { _malloc: vi.fn(() => 8) };
    expect(() => checkedMalloc(mod, 0)).toThrow(/invalid wasm allocation/i);
    expect(() => checkedMalloc(mod, -10)).toThrow(/invalid wasm allocation/i);
    expect(() => checkedMalloc(mod, Number.NaN)).toThrow(/invalid wasm allocation/i);
    expect(() => checkedMalloc(mod, 0x80000000)).toThrow(/invalid wasm allocation/i);
    expect(mod._malloc).not.toHaveBeenCalled();
  });

  it("writes NUL-terminated UTF-8 bytes when allocation succeeds", () => {
    const heap = new Uint8Array(32).fill(0xff);
    const mod = {
      _malloc: vi.fn(() => 4),
      HEAPU8: heap,
    };
    const ptr = allocUtf8Checked(mod, "ok");
    expect(ptr).toBe(4);
    expect(Array.from(heap.subarray(4, 7))).toEqual([0x6f, 0x6b, 0x00]);
  });
});
// biome-ignore-end lint/style/useNamingConvention: Mock Emscripten WASM heap symbol
