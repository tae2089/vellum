import { describe, expect, it, vi } from "vitest";
import { allocUtf8Checked, checkedMalloc, withWasmBuffers } from "../src/worker/wasm-memory.js";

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

describe("synchronous temporary buffers (#1406)", () => {
  it("uses the current heap after growth and frees in reverse order", () => {
    const released: number[] = [];
    const mod = {
      HEAPU8: new Uint8Array(8),
      _malloc(size: number) {
        const previous = this.HEAPU8;
        this.HEAPU8 = new Uint8Array(new ArrayBuffer(previous.length + size + 4), 4);
        this.HEAPU8.fill(255);
        this.HEAPU8.set(previous);
        return previous.length;
      },
      _free: (ptr: number) => released.push(ptr),
    };
    const output = withWasmBuffers(mod, ({ utf8, utf16, bytes }) => {
      const a = utf8("한");
      const b = utf16("글🌐");
      const c = bytes(new Uint8ClampedArray([1, 2, 3, 4]).subarray(1, 3));
      const heap = mod.HEAPU8;
      expect(new TextDecoder().decode(heap.subarray(a, b))).toBe("한\0");
      expect(new TextDecoder("utf-16le").decode(heap.subarray(b, c))).toBe("글🌐\0");
      expect(released).toEqual([]);
      return heap.slice(c);
    });
    expect(output).toEqual(new Uint8Array([2, 3]));
    expect(released).toEqual([20, 12, 8]);
  });

  it("registers the current buffer before copying and propagates callback errors", () => {
    const mod = { HEAPU8: new Uint8Array(16), _malloc: vi.fn(() => 8), _free: vi.fn() };
    mod._malloc.mockReturnValueOnce(4);
    expect(() =>
      withWasmBuffers(mod, ({ malloc, bytes }) => {
        malloc(4);
        bytes(new Uint8Array(12));
      }),
    ).toThrow(RangeError);
    expect(mod._free.mock.calls).toEqual([[8], [4]]);
    const failure = new Error("callback");
    expect(() =>
      withWasmBuffers(mod, ({ utf8 }) => {
        utf8("a");
        throw failure;
      }),
    ).toThrow(failure);
    expect(mod._free.mock.calls).toEqual([[8], [4], [8]]);
    expect(withWasmBuffers(mod, ({ utf16 }) => utf16("ok"))).toBe(8);
    expect(mod._free).toHaveBeenCalledTimes(4);
  });
});
// biome-ignore-end lint/style/useNamingConvention: Mock Emscripten WASM heap symbol
