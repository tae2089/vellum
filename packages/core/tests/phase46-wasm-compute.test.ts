// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeCcittGroup3, decodeCcittGroup4 } from "../src/adapters/tiff-ccitt.js";
import { inflateTiffDeflate } from "../src/adapters/tiff-deflate.js";
import { decodeTiffLzw } from "../src/adapters/tiff-lzw.js";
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

  it("routes large TIFF LZW, CCITT G3/G4, and Deflate chunks to Rust WASM", async () => {
    const heap = createMockHeap();
    const lzwFn = vi.fn((_s: number, _l: number, _m: number, lenPtr: number) =>
      heap.writeBytesAt(lenPtr, new Uint8Array([1, 2, 3, 4])),
    );
    const ccittFn = vi.fn(
      (_s: number, _l: number, _w: number, _h: number, flags: number, _f: number, lenPtr: number) =>
        heap.writeBytesAt(lenPtr, new Uint8Array([flags])),
    );
    const zlibFn = vi.fn((_s: number, _l: number, _m: number, lenPtr: number) =>
      heap.writeBytesAt(lenPtr, new Uint8Array([9, 8, 7])),
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_decode_tiff_lzw: lzwFn,
      _vellum_rs_decode_tiff_ccitt: ccittFn,
      _vellum_rs_inflate_zlib: zlibFn,
    } as unknown as BinaryWasmExports);

    const lzwOut = decodeTiffLzw(new Uint8Array([0x80, 0x20]), 64 * 1024);
    expect(Array.from(lzwOut)).toEqual([1, 2, 3, 4]);
    expect(lzwFn).toHaveBeenCalledTimes(1);

    const g3Out = decodeCcittGroup3(new Uint8Array([0xff]), 256, 256, true, false);
    const g4Out = decodeCcittGroup4(new Uint8Array([0xff]), 256, 256);
    expect(Array.from(g3Out)).toEqual([2]);
    expect(Array.from(g4Out)).toEqual([1]);
    expect(ccittFn).toHaveBeenCalledTimes(2);

    const defOut = await inflateTiffDeflate(new Uint8Array([0x78, 0x9c, 0x03, 0x00]), 64 * 1024);
    expect(Array.from(defOut)).toEqual([9, 8, 7]);
    expect(zlibFn).toHaveBeenCalledTimes(1);
    expect(heap.freed.length).toBe(4);
  });
});
