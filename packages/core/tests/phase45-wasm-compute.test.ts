// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDxfEntitiesWithFallback } from "../src/adapters/binary-wasm-helpers.js";
import { decodeDicomRleFrame } from "../src/adapters/dicom-rle.js";
import { bilinearDownsample } from "../src/pdf-image-optimize.js";
import { unfilterPngRows } from "../src/pdf-png-predictor.js";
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

describe("Phase 45 compute WASM bridges", () => {
  it("routes large bilinearDownsample calls to vellum_rs_bilinear_downsample", () => {
    const heap = createMockHeap(2 * 1024 * 1024);
    const dsFn = vi.fn(
      (
        _ptr: number,
        _len: number,
        srcW: number,
        srcH: number,
        dstW: number,
        dstH: number,
        ch: number,
        lenPtr: number,
      ) => {
        expect([srcW, srcH, dstW, dstH, ch]).toEqual([128, 128, 64, 64, 3]);
        return heap.writeBytesAt(lenPtr, new Uint8Array(64 * 64 * 3).fill(77));
      },
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_bilinear_downsample: dsFn,
    } as unknown as BinaryWasmExports);

    const out = bilinearDownsample(new Uint8Array(128 * 128 * 3), 128, 128, 64, 64, 3);
    expect(dsFn).toHaveBeenCalledTimes(1);
    expect(out.byteLength).toBe(64 * 64 * 3);
    expect(out[0]).toBe(77);
    expect(heap.freed.length).toBe(1);
  });

  it("routes large unfilterPngRows calls to vellum_rs_unfilter_png_rows", () => {
    const heap = createMockHeap(2 * 1024 * 1024);
    const ufFn = vi.fn(
      (_ptr: number, _len: number, w: number, h: number, ch: number, lenPtr: number) => {
        expect([w, h, ch]).toEqual([128, 100, 3]);
        return heap.writeBytesAt(lenPtr, new Uint8Array(128 * 100 * 3).fill(91));
      },
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_unfilter_png_rows: ufFn,
    } as unknown as BinaryWasmExports);

    const raw = new Uint8Array((128 * 3 + 1) * 100);
    const out = unfilterPngRows(raw, 128, 100, 3);
    expect(ufFn).toHaveBeenCalledTimes(1);
    expect(out?.byteLength).toBe(128 * 100 * 3);
    expect(out?.[0]).toBe(91);
    expect(heap.freed.length).toBe(1);
  });

  it("routes large decodeDicomRleFrame calls to vellum_rs_decode_dicom_rle_frame", () => {
    const heap = createMockHeap(2 * 1024 * 1024);
    const rleFn = vi.fn(
      (
        _ptr: number,
        _len: number,
        w: number,
        h: number,
        bits: number,
        spp: number,
        lenPtr: number,
      ) => {
        expect([w, h, bits, spp]).toEqual([128, 128, 16, 1]);
        return heap.writeBytesAt(lenPtr, new Uint8Array(128 * 128 * 2).fill(5));
      },
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_decode_dicom_rle_frame: rleFn,
    } as unknown as BinaryWasmExports);

    const frame = new Uint8Array(64 + 512);
    new DataView(frame.buffer).setUint32(0, 2, true);
    new DataView(frame.buffer).setUint32(4, 64, true);
    new DataView(frame.buffer).setUint32(8, 320, true);
    // Each of the two segments must supply 128 rows of 128 samples.
    expect(() => decodeDicomRleFrame(frame, 128, 128, 16, 1)).toThrow(/truncated/);
    expect(rleFn).not.toHaveBeenCalled();
    for (let offset = 64; offset < frame.length; offset += 2) frame.set([129, 5], offset);
    const out = decodeDicomRleFrame(frame, 128, 128, 16, 1);
    expect(rleFn).toHaveBeenCalledTimes(1);
    expect(out.byteLength).toBe(128 * 128 * 2);
    expect(out[0]).toBe(5);
    expect(heap.freed.length).toBe(1);
  });

  it("routes DXF with BLOCKS/INSERT/SPLINE/HATCH/ELLIPSE to Rust WASM", () => {
    const heap = createMockHeap(2 * 1024 * 1024);
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const responseJson = JSON.stringify({
      entities: [
        {
          kind: "ellipse",
          layer: "CURVE",
          colorIndex: 5,
          cx: 10,
          cy: 20,
          majorX: 30,
          majorY: 0,
          ratio: 0.5,
          startParam: 0,
          endParam: 6.283185,
        },
      ],
      layers: ["CURVE"],
      truncated: false,
    });
    const dxfFn = vi.fn(() => {
      const bytes = enc.encode(`${responseJson}\0`);
      const ptr = heap._malloc(bytes.byteLength);
      heap.HEAPU8.set(bytes, ptr);
      return ptr;
    });
    setBinaryWasmModule({
      ...heap,
      UTF8ToString: (ptr: number) => {
        let end = ptr;
        while (end < heap.HEAPU8.length && heap.HEAPU8[end] !== 0) end++;
        return dec.decode(heap.HEAPU8.subarray(ptr, end));
      },
      _vellum_rs_parse_dxf_stream_json: dxfFn,
    } as unknown as BinaryWasmExports);

    const dxf =
      "0\nSECTION\n2\nBLOCKS\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n0\nELLIPSE\n0\nSPLINE\n0\nHATCH\n0\nENDSEC\n" +
      " ".repeat(40_000);
    const entities = parseDxfEntitiesWithFallback(dxf, () => []);
    expect(dxfFn).toHaveBeenCalledTimes(1);
    expect(entities.length).toBe(1);
    expect(entities[0]).toMatchObject({ kind: "ellipse", layer: "CURVE", colorIndex: 5 });
  });
});
