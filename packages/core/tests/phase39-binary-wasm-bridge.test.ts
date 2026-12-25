import { describe, expect, it, vi } from "vitest";
import {
  applyDicomLut16WithWasm,
  type BinaryWasmExports,
  DEFAULT_BINARY_WASM_THRESHOLD_BYTES,
  decodeTiffPageWithWasm,
  diffRgbaWithWasm,
  diffTextLinesWithWasm,
  encryptAesCbcWithWasm,
  encryptRc4WithWasm,
  getBinaryWasmModule,
  parseDxfStreamWithWasm,
  runBinaryWithWasmFallback,
  setBinaryWasmModule,
} from "../src/worker/binary-wasm-bridge.js";

function createMockBinaryWasm(overrides?: Partial<BinaryWasmExports>): BinaryWasmExports {
  const heap = new Uint8Array(64 * 1024);
  const decoder = new TextDecoder();
  const strMap = new Map<number, string>();
  let cursor = 32;

  const allocBytes = (bytes: Uint8Array): number => {
    const ptr = cursor;
    heap.set(bytes, ptr);
    cursor += bytes.byteLength + 16;
    return ptr;
  };
  const writeLen = (ptr: number, len: number) => {
    heap[ptr] = len & 0xff;
    heap[ptr + 1] = (len >>> 8) & 0xff;
    heap[ptr + 2] = (len >>> 16) & 0xff;
    heap[ptr + 3] = (len >>> 24) & 0xff;
  };

  const mod: BinaryWasmExports = {
    // biome-ignore lint/style/useNamingConvention: Emscripten heap symbol
    HEAPU8: heap,
    _malloc: (size: number) => {
      const ptr = cursor;
      cursor += size + 8;
      return ptr;
    },
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
    UTF8ToString: (ptr: number) => {
      const found = strMap.get(ptr);
      if (found !== undefined) return found;
      let end = ptr;
      while (end < heap.byteLength && heap[end] !== 0) end++;
      return decoder.decode(heap.subarray(ptr, end));
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_string: (ptr: number) => {
      strMap.delete(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_bytes: () => {},
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_encrypt_rc4: (_k, _kl, dataPtr, dataLen, outLenPtr) => {
      const out = heap.slice(dataPtr, dataPtr + dataLen).map((b) => b ^ 0x5a);
      writeLen(outLenPtr, out.byteLength);
      return allocBytes(out);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_encrypt_aes_cbc: (_k, _kl, ivPtr, dataPtr, dataLen, outLenPtr) => {
      const out = new Uint8Array(16 + dataLen);
      out.set(heap.subarray(ivPtr, ivPtr + 16), 0);
      out.set(heap.subarray(dataPtr, dataPtr + dataLen), 16);
      writeLen(outLenPtr, out.byteLength);
      return allocBytes(out);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_diff_rgba_json: (_b, _a, _len, width, height) => {
      const ptr = cursor;
      cursor += 16;
      strMap.set(
        ptr,
        JSON.stringify({
          width,
          height,
          changedPixels: 1,
          totalPixels: width * height,
          changeRatio: 0.5,
        }),
      );
      return ptr;
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_diff_text_lines_json: () => {
      const ptr = cursor;
      cursor += 16;
      strMap.set(
        ptr,
        JSON.stringify({
          ops: [{ kind: "equal", value: "하나" }],
          addedCount: 0,
          removedCount: 0,
          unchangedCount: 1,
          changeRatio: 0,
        }),
      );
      return ptr;
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_decode_tiff_page_json: (_t, _tl, pageIndex) => {
      const ptr = cursor;
      cursor += 16;
      strMap.set(
        ptr,
        JSON.stringify({ pageIndex, pageCount: 2, width: 1, height: 1, rgba: [255, 0, 0, 255] }),
      );
      return ptr;
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_apply_dicom_lut16_rgba: (_p, width, height, _wc, _ww, _s, _i, _m, outLenPtr) => {
      const out = new Uint8Array(width * height * 4).fill(128);
      writeLen(outLenPtr, out.byteLength);
      return allocBytes(out);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_dxf_stream_json: () => {
      const ptr = cursor;
      cursor += 16;
      strMap.set(
        ptr,
        JSON.stringify({
          entities: [{ kind: "line", layer: "WALL" }],
          layers: ["WALL"],
          truncated: false,
        }),
      );
      return ptr;
    },
    ...overrides,
  };
  return mod;
}

describe("Phase 39: binary crypto/diff/TIFF/DICOM/DXF WASM bridge", () => {
  it("roundtrips all 7 C ABI calls and frees allocated buffers", () => {
    const base = createMockBinaryWasm();
    const freeBytesSpy = vi.fn();
    const mod = createMockBinaryWasm({
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_free_bytes: (ptr, len) => {
        freeBytesSpy(ptr, len);
        base._vellum_rs_free_bytes?.(ptr, len);
      },
    });

    const rc4 = encryptRc4WithWasm(new Uint8Array([1, 2]), new Uint8Array([0x5a, 0x00]), mod);
    expect(Array.from(rc4 ?? [])).toEqual([0x00, 0x5a]);

    const aes = encryptAesCbcWithWasm(
      new Uint8Array(16),
      new Uint8Array(16).fill(9),
      new Uint8Array([1, 2, 3]),
      mod,
    );
    expect(aes?.byteLength).toBe(19);

    const diff = diffRgbaWithWasm(new Uint8Array(8), new Uint8Array(8), 2, 1, 16, mod);
    expect(diff?.changedPixels).toBe(1);

    const textDiff = diffTextLinesWithWasm("하나", "하나", mod);
    expect(textDiff?.unchangedCount).toBe(1);

    const tiff = decodeTiffPageWithWasm(new Uint8Array([0x49, 0x49, 42, 0]), 1, mod);
    expect(tiff?.pageIndex).toBe(1);

    const lut = applyDicomLut16WithWasm(
      new Uint16Array([0, 500]),
      2,
      1,
      { windowCenter: 500, windowWidth: 1000, rescaleSlope: 1, rescaleIntercept: 0 },
      mod,
    );
    expect(lut?.byteLength).toBe(8);

    const dxf = parseDxfStreamWithWasm("0\nLINE\n", mod);
    expect(dxf?.layers).toEqual(["WALL"]);
    expect(freeBytesSpy).toHaveBeenCalledTimes(3);
  });

  it("routes by threshold and falls back safely on null or OOM", () => {
    const mod = createMockBinaryWasm();
    setBinaryWasmModule(mod);
    try {
      expect(getBinaryWasmModule()).toBe(mod);
      expect(
        runBinaryWithWasmFallback(
          128,
          () => "wasm",
          () => "ts",
        ).source,
      ).toBe("ts-fallback");
      expect(
        runBinaryWithWasmFallback(
          DEFAULT_BINARY_WASM_THRESHOLD_BYTES,
          () => "wasm",
          () => "ts",
        ).source,
      ).toBe("wasm");
      const oom = createMockBinaryWasm({ _malloc: () => 0 });
      const res = runBinaryWithWasmFallback(
        DEFAULT_BINARY_WASM_THRESHOLD_BYTES,
        (m) => encryptRc4WithWasm(new Uint8Array(16), new Uint8Array(16), m),
        () => new Uint8Array([7]),
        { module: oom },
      );
      expect(res.source).toBe("ts-fallback");
      expect(Array.from(res.data)).toEqual([7]);
    } finally {
      setBinaryWasmModule(null);
    }
  });
});
