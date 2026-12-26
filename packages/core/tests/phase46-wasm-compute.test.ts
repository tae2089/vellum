// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeHash2B } from "../src/pdf-aes-crypto.js";
import { type BinaryWasmExports, setBinaryWasmModule } from "../src/worker/binary-wasm-bridge.js";

function createMockHeap(initialBytes = 2 * 1024 * 1024) {
  const heap = new Uint8Array(initialBytes);
  let cursor = 16;
  const freed: Array<{ ptr: number; len: number }> = [];
  const malloc = (size: number): number => {
    const ptr = Math.ceil(cursor / 8) * 8;
    cursor = ptr + Math.max(1, size);
    return ptr;
  };
  const writeBytesAt = (lenPtr: number, bytes: Uint8Array): number => {
    const outPtr = malloc(bytes.byteLength);
    heap.set(bytes, outPtr);
    new DataView(heap.buffer).setUint32(lenPtr, bytes.byteLength, true);
    return outPtr;
  };
  return {
    HEAPU8: heap,
    freed,
    _malloc: malloc,
    _free: () => {},
    UTF8ToString: () => "",
    stringToUTF8: () => {},
    _vellum_rs_free_string: () => {},
    _vellum_rs_free_bytes: (ptr: number, len: number) => {
      freed.push({ ptr, len });
    },
    writeBytesAt,
  };
}

afterEach(() => {
  setBinaryWasmModule(null);
});

describe("Phase 46 WASM compute bridges", () => {
  it("routes computeHash2B to vellum_rs_compute_hash_2b and zeroizes sensitive inputs", () => {
    const heap = createMockHeap();
    const seen = { pwdPtr: 0, pwdLen: 0, saltPtr: 0, saltLen: 0, uPtr: 0, uLen: 0 };
    const hashFn = vi.fn(
      (
        pwdPtr: number,
        pwdLen: number,
        saltPtr: number,
        saltLen: number,
        uPtr: number,
        uLen: number,
        outLenPtr: number,
      ) => {
        Object.assign(seen, { pwdPtr, pwdLen, saltPtr, saltLen, uPtr, uLen });
        return heap.writeBytesAt(outLenPtr, new Uint8Array(32).fill(0x7e));
      },
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_compute_hash_2b: hashFn,
    } as unknown as BinaryWasmExports);

    const pwd = new Uint8Array([0x50, 0x57, 0x44]);
    const salt = new Uint8Array(8).fill(0x12);
    const uEntry = new Uint8Array(48).fill(0x34);
    const out = computeHash2B(pwd, salt, uEntry);
    expect(hashFn).toHaveBeenCalledTimes(1);
    expect(out.byteLength).toBe(32);
    expect(out[0]).toBe(0x7e);
    expect(heap.HEAPU8.subarray(seen.pwdPtr, seen.pwdPtr + seen.pwdLen).every((b) => b === 0)).toBe(
      true,
    );
    expect(
      heap.HEAPU8.subarray(seen.saltPtr, seen.saltPtr + seen.saltLen).every((b) => b === 0),
    ).toBe(true);
    expect(heap.HEAPU8.subarray(seen.uPtr, seen.uPtr + seen.uLen).every((b) => b === 0)).toBe(true);
    expect(heap.freed.length).toBe(1);
  });
});
