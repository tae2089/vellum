// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeTiffPageDescriptor } from "../src/adapters/tiff-adapter.js";
import { diffRgbaBuffers } from "../src/document-diff.js";
import { type BinaryWasmExports, setBinaryWasmModule } from "../src/worker/binary-wasm-bridge.js";

export function createBinaryMockHeap(initialBytes = 2 * 1024 * 1024) {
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

describe("Phase 44 WASM compute bridges", () => {
  it("routes large diffRgbaBuffers to raw heatmap byte buffer WASM FFI", () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const width = 100;
    const height = 100;
    const len = width * height * 4;
    const heatmapFn = vi.fn(
      (
        _b: number,
        _a: number,
        _l: number,
        _w: number,
        _h: number,
        _t: number,
        changedPtr: number,
        lenPtr: number,
      ) => {
        new DataView(heap.HEAPU8.buffer).setUint32(changedPtr, 42, true);
        return heap.writeBytesAt(lenPtr, new Uint8Array(len).fill(239));
      },
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_diff_rgba_heatmap: heatmapFn,
    } as unknown as BinaryWasmExports);

    const before = new Uint8Array(len);
    const after = new Uint8Array(len);
    const res = diffRgbaBuffers(before, after, width, height, { threshold: 12 });
    expect(heatmapFn).toHaveBeenCalledTimes(1);
    expect(res.changedPixels).toBe(42);
    expect(res.totalPixels).toBe(10_000);
    expect(res.heatmap[0]).toBe(239);
    expect(heap.freed.length).toBe(1);
  });

  it("prefers raw RGBA byte buffer FFI for TIFF decoding over JSON arrays (#1203)", () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const jsonSpy = vi.fn(() => 0);
    const rawFn = vi.fn((_t: number, _l: number, _p: number, metaPtr: number, lenPtr: number) => {
      const view = new DataView(heap.HEAPU8.buffer);
      view.setUint32(metaPtr, 2, true);
      view.setUint32(metaPtr + 4, 2, true);
      view.setUint32(metaPtr + 8, 1, true);
      return heap.writeBytesAt(lenPtr, new Uint8Array(16).fill(180));
    });
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_decode_tiff_page_rgba: rawFn,
      _vellum_rs_decode_tiff_page_json: jsonSpy,
    } as unknown as BinaryWasmExports);

    const out = decodeTiffPageDescriptor(
      new Uint8Array(40_000),
      {
        width: 2,
        height: 2,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        compression: 1,
        photometric: 2,
        orientation: 1,
        stripOffsets: [0],
        stripByteCounts: [16],
        rowsPerStrip: 2,
        planarConfiguration: 1,
        predictor: 1,
        fillOrder: 1,
      },
      0,
    );
    expect(rawFn).toHaveBeenCalledTimes(1);
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(out.rgba[0]).toBe(180);
    expect(heap.freed.length).toBe(1);
  });
});
