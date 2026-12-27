// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import { createZipReadBudget, readZipEntryBytes } from "../src/adapters/office-zip.js";
import { decodeTiffPageDescriptor } from "../src/adapters/tiff-adapter.js";
import { diffRgbaBuffers } from "../src/document-diff.js";
import { aesCbcEncryptPkcs7WithIvForTest } from "../src/pdf-aes-crypto-internal.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import { optimizePdfBytes } from "../src/pdf-optimizer.js";
import {
  type BinaryWasmExports,
  encryptRc4WithWasm,
  setBinaryWasmModule,
} from "../src/worker/binary-wasm-bridge.js";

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

  it("routes large zlibInflateSync payloads to vellum_rs_inflate_zlib", () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const inflateFn = vi.fn((_ptr: number, _len: number, maxBytes: number, outLenPtr: number) => {
      expect(maxBytes).toBe(128 * 1024);
      return heap.writeBytesAt(outLenPtr, new Uint8Array([1, 2, 3, 4]));
    });
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_inflate_zlib: inflateFn,
    } as unknown as BinaryWasmExports);

    const payload = new Uint8Array(40_000);
    payload[0] = 0x78;
    payload[1] = 0x9c;
    const out = zlibInflateSync(payload, 128 * 1024);
    expect(inflateFn).toHaveBeenCalledTimes(1);
    expect(Array.from(out ?? [])).toEqual([1, 2, 3, 4]);
    expect(heap.freed.length).toBe(1);
  });

  it("routes large DEFLATE ZIP entries to vellum_rs_inflate_raw and decrements budget", async () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const rawFn = vi.fn((_ptr: number, _len: number, maxBytes: number, outLenPtr: number) => {
      expect(maxBytes).toBe(64 * 1024);
      return heap.writeBytesAt(outLenPtr, new Uint8Array(100).fill(7));
    });
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_inflate_raw: rawFn,
    } as unknown as BinaryWasmExports);

    const compressedSize = 40_000;
    const zipBytes = new Uint8Array(30 + compressedSize);
    new DataView(zipBytes.buffer).setUint32(0, 0x04034b50, true);
    const budget = createZipReadBudget(64 * 1024);
    const out = await readZipEntryBytes(
      zipBytes,
      {
        name: "xl/worksheets/sheet1.xml",
        method: 8,
        compressedSize,
        uncompressedSize: 100,
        localHeaderOffset: 0,
      },
      { budget },
    );
    expect(rawFn).toHaveBeenCalledTimes(1);
    expect(out.byteLength).toBe(100);
    expect(out[0]).toBe(7);
    expect(budget.remainingBytes).toBe(64 * 1024 - 100);
    expect(heap.freed.length).toBe(1);
  });

  it("routes large aesCbcEncryptPkcs7 to WASM and zeroizes key/iv/data buffers", () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const seenPtrs = { key: 0, keyLen: 0, iv: 0, data: 0, dataLen: 0 };
    const aesFn = vi.fn(
      (
        keyPtr: number,
        keyLen: number,
        ivPtr: number,
        dataPtr: number,
        dataLen: number,
        outLenPtr: number,
      ) => {
        Object.assign(seenPtrs, { key: keyPtr, keyLen, iv: ivPtr, data: dataPtr, dataLen });
        expect(heap.HEAPU8[keyPtr]).toBe(0xaa);
        expect(heap.HEAPU8[ivPtr]).toBe(0xbb);
        expect(heap.HEAPU8[dataPtr]).toBe(0xcc);
        return heap.writeBytesAt(outLenPtr, new Uint8Array(32).fill(0x55));
      },
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_encrypt_aes_cbc: aesFn,
    } as unknown as BinaryWasmExports);

    const key = new Uint8Array(32).fill(0xaa);
    const iv = new Uint8Array(16).fill(0xbb);
    const plaintext = new Uint8Array(40_000).fill(0xcc);
    const out = aesCbcEncryptPkcs7WithIvForTest(key, plaintext, iv);
    expect(aesFn).toHaveBeenCalledTimes(1);
    expect(out.byteLength).toBe(32);
    expect(out[0]).toBe(0x55);
    expect(
      heap.HEAPU8.subarray(seenPtrs.key, seenPtrs.key + seenPtrs.keyLen).every((b) => b === 0),
    ).toBe(true);
    expect(heap.HEAPU8.subarray(seenPtrs.iv, seenPtrs.iv + 16).every((b) => b === 0)).toBe(true);
    expect(
      heap.HEAPU8.subarray(seenPtrs.data, seenPtrs.data + seenPtrs.dataLen).every((b) => b === 0),
    ).toBe(true);
    expect(heap.freed.length).toBe(1);
  });

  it("zeroizes key and data buffers on encryptRc4WithWasm exit", () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const seenPtrs = { key: 0, keyLen: 0, data: 0, dataLen: 0 };
    const rc4Fn = vi.fn(
      (keyPtr: number, keyLen: number, dataPtr: number, dataLen: number, outLenPtr: number) => {
        Object.assign(seenPtrs, { key: keyPtr, keyLen, data: dataPtr, dataLen });
        return heap.writeBytesAt(outLenPtr, new Uint8Array([9, 8, 7]));
      },
    );
    const mod = {
      ...heap,
      _vellum_rs_encrypt_rc4: rc4Fn,
    } as unknown as BinaryWasmExports;

    const out = encryptRc4WithWasm(
      new Uint8Array(16).fill(0x11),
      new Uint8Array(64).fill(0x22),
      mod,
    );
    expect(Array.from(out ?? [])).toEqual([9, 8, 7]);
    expect(
      heap.HEAPU8.subarray(seenPtrs.key, seenPtrs.key + seenPtrs.keyLen).every((b) => b === 0),
    ).toBe(true);
    expect(
      heap.HEAPU8.subarray(seenPtrs.data, seenPtrs.data + seenPtrs.dataLen).every((b) => b === 0),
    ).toBe(true);
    expect(heap.freed.length).toBe(1);
  });

  it("routes large optimizePdfBytes GC/dedup through vellum_rs_analyze_pdf_gc_json", () => {
    const heap = createBinaryMockHeap(4 * 1024 * 1024);
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const freedStrings: number[] = [];
    let jsonText = JSON.stringify({
      totalObjects: 5,
      reachableObjects: 4,
      unreachableObjectNumbers: [5],
      duplicateStreams: [{ duplicateObj: 4, canonicalObj: 3, sha256: "deadbeef" }],
    });
    const gcFn = vi.fn((_pdfPtr: number, _pdfLen: number) => {
      const encoded = enc.encode(`${jsonText}\0`);
      const ptr = heap._malloc(encoded.byteLength);
      heap.HEAPU8.set(encoded, ptr);
      return ptr;
    });
    setBinaryWasmModule({
      ...heap,
      UTF8ToString: (ptr: number) => {
        let end = ptr;
        while (end < heap.HEAPU8.length && heap.HEAPU8[end] !== 0) end++;
        return dec.decode(heap.HEAPU8.subarray(ptr, end));
      },
      _vellum_rs_free_string: (ptr: number) => {
        freedStrings.push(ptr);
      },
      _vellum_rs_analyze_pdf_gc_json: gcFn,
    } as unknown as BinaryWasmExports);

    const payload = "A".repeat(20_000);
    const pdfStr =
      "%PDF-1.7\n" +
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R 4 0 R] >>\nendobj\n" +
      `3 0 obj\n<< /Length ${payload.length} >>\nstream\n${payload}\nendstream\nendobj\n` +
      `4 0 obj\n<< /Length ${payload.length} >>\nstream\n${payload}\nendstream\nendobj\n` +
      "5 0 obj\n<< /Type /Orphan >>\nendobj\n" +
      "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n";
    const pdfBytes = enc.encode(pdfStr);
    expect(pdfBytes.byteLength).toBeGreaterThan(32 * 1024);

    const res = optimizePdfBytes(pdfBytes);
    expect(gcFn).toHaveBeenCalledTimes(1);
    expect(freedStrings.length).toBe(1);
    expect(res.removedObjectCount).toBe(1);
    expect(res.deduplicatedStreamCount).toBe(1);
    const outText = dec.decode(res.bytes);
    expect(outText).toContain("/Kids [3 0 R 3 0 R]");
    expect(outText).not.toContain("/Type /Orphan");

    // Equal counts do not establish that both analyzers found the same objects.
    jsonText = JSON.stringify({
      totalObjects: 5,
      reachableObjects: 4,
      unreachableObjectNumbers: [3],
      duplicateStreams: [],
    });
    const different = optimizePdfBytes(pdfBytes);
    expect(gcFn).toHaveBeenCalledTimes(2);
    expect(freedStrings.length).toBe(2);
    expect(different.bytes).toBe(pdfBytes);
    expect(different.removedObjectCount).toBe(0);
  });
});
