import { describe, expect, it, vi } from "vitest";
import { diffRgbaWithWasm, diffTextLinesWithWasm } from "../src/worker/binary-wasm-bridge.js";
import {
  type BinaryWasmExtraExports,
  diffRgbaHeatmapWithWasm,
  inflateRawWithWasm,
  inflateZlibWithWasm,
} from "../src/worker/binary-wasm-extra.js";
import {
  type OoxmlWasmExports,
  parseDocxStreamWithWasm,
  parseXlsxWorkbookWithWasm,
} from "../src/worker/office-wasm-bridge.js";

type Bridge = BinaryWasmExtraExports & OoxmlWasmExports;
const before = new Uint8Array([9, 0, 0, 0, 255]).subarray(1);
const after = new Uint8Array([255, 0, 0, 255]);
const archive = new Uint8Array([1, 2, 3]);
const summary = { width: 1, height: 1, changedPixels: 1, totalPixels: 1, changeRatio: 1 };
const textDiff = {
  ops: [
    { kind: "delete", value: "가" },
    { kind: "insert", value: "나" },
  ],
  addedCount: 1,
  removedCount: 1,
  unchangedCount: 0,
  changeRatio: 1,
};
const doc = { title: "문서", blocks: [], truncated: false };
const sheet = {
  rows: 0,
  cols: 0,
  cells: [],
  merges: [],
  truncatedCells: false,
  omittedCellCount: 0,
};
const outputPtr = 512;

function fixture(failAt = 0) {
  const heap = new Uint8Array(1024).fill(0xff);
  const view = new DataView(heap.buffer);
  const allocated: number[] = [];
  const freed: number[] = [];
  const outputs: number[][] = [];
  let attempts = 0;
  let next = 8;

  function read(ptr: number) {
    return new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr)));
  }
  function writeJson(value: unknown) {
    heap.set(new TextEncoder().encode(`${JSON.stringify(value)}\0`), outputPtr);
    return outputPtr;
  }
  function writeBytes(lengthPtr: number, value: Uint8Array) {
    heap.set(value, outputPtr);
    view.setUint32(lengthPtr, value.length, true);
    return outputPtr;
  }
  function checkPixels(a: number, b: number, length: number) {
    expect(heap.subarray(a, a + length)).toEqual(before);
    expect(heap.subarray(b, b + length)).toEqual(after);
  }

  // biome-ignore-start lint/style/useNamingConvention: Emscripten and Rust C ABI mock symbols
  const mod: Bridge = {
    HEAPU8: heap,
    _malloc(size) {
      if (++attempts === failAt) return 0;
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      allocated.push(ptr);
      return ptr;
    },
    _free(ptr) {
      freed.push(ptr);
    },
    UTF8ToString: read,
    _vellum_rs_free_string(ptr) {
      outputs.push([ptr]);
    },
    _vellum_rs_free_bytes(ptr, length) {
      outputs.push([ptr, length]);
      heap.fill(0, ptr, ptr + length);
    },
    _vellum_rs_diff_rgba_json(a, b, len) {
      checkPixels(a, b, len);
      return writeJson(summary);
    },
    _vellum_rs_diff_rgba_heatmap(a, b, len, _w, _h, _threshold, changedPtr, lengthPtr) {
      checkPixels(a, b, len);
      view.setUint32(changedPtr, 1, true);
      return writeBytes(lengthPtr, after);
    },
    _vellum_rs_diff_text_lines_json(a, b) {
      expect([read(a), read(b)]).toEqual(["가", "나"]);
      return writeJson(textDiff);
    },
    _vellum_rs_parse_docx_stream_xml(title, xml) {
      expect([read(title), read(xml)]).toEqual(["문서", "<body/>"]);
      return writeJson(doc);
    },
    _vellum_rs_parse_xlsx_workbook(bytesPtr, bytesLen, namePtr) {
      expect([heap.subarray(bytesPtr, bytesPtr + bytesLen), read(namePtr)]).toEqual([
        archive,
        "book.xlsx",
      ]);
      return writeJson({ ok: true, workbook: sheet });
    },
    _vellum_rs_inflate_raw(ptr, len, cap, lengthPtr) {
      expect([heap.subarray(ptr, ptr + len), cap]).toEqual([archive, 64]);
      return writeBytes(lengthPtr, new Uint8Array([7, 8]));
    },
    _vellum_rs_inflate_zlib(ptr, len, cap, lengthPtr) {
      expect([heap.subarray(ptr, ptr + len), cap]).toEqual([archive, 64]);
      return writeBytes(lengthPtr, new Uint8Array([9]));
    },
  };
  // biome-ignore-end lint/style/useNamingConvention: Emscripten and Rust C ABI mock symbols

  function verify(count: number, output?: number[]) {
    expect(allocated).toHaveLength(count);
    expect(freed).toEqual(allocated.slice().reverse());
    expect(outputs).toEqual(output ? [output] : []);
    expect(heap[0]).toBe(0xff);
    allocated.length = 0;
    freed.length = 0;
    outputs.length = 0;
  }
  return { mod, verify };
}

function heatmap(mod: Bridge) {
  const pixels = new Uint8ClampedArray(before.buffer, before.byteOffset, before.byteLength);
  return diffRgbaHeatmapWithWasm(pixels, after, 1, 1, 16, mod);
}

const operations = [
  {
    name: "pixel comparison",
    run: (mod: Bridge) => diffRgbaWithWasm(before, after, 1, 1, 16, mod),
    expected: summary,
    output: [outputPtr],
    count: 2,
  },
  {
    name: "text comparison",
    run: (mod: Bridge) => diffTextLinesWithWasm("가", "나", mod),
    expected: textDiff,
    output: [outputPtr],
    count: 2,
  },
  {
    name: "heatmap",
    run: heatmap,
    expected: { ...summary, heatmap: new Uint8ClampedArray(after) },
    output: [outputPtr, 4],
    count: 4,
  },
  {
    name: "DOCX stream",
    run: (mod: Bridge) => parseDocxStreamWithWasm("문서", "<body/>", mod),
    expected: doc,
    output: [outputPtr],
    count: 2,
  },
  {
    name: "XLSX workbook",
    run: (mod: Bridge) => parseXlsxWorkbookWithWasm(archive, "book.xlsx", undefined, mod),
    expected: { ok: true, workbook: sheet },
    output: [outputPtr],
    count: 2,
  },
  {
    name: "raw DEFLATE",
    run: (mod: Bridge) => inflateRawWithWasm(archive, 64, mod),
    expected: new Uint8Array([7, 8]),
    output: [outputPtr, 2],
    count: 2,
  },
  {
    name: "zlib",
    run: (mod: Bridge) => inflateZlibWithWasm(archive, 64, mod),
    expected: new Uint8Array([9]),
    output: [outputPtr, 1],
    count: 2,
  },
];

describe("diff and Office temporary WASM buffers (#1406)", () => {
  for (const { name, run, count, expected, output } of operations) {
    const stages = Array.from({ length: count }, (_, i) => i + 1);
    it.each(stages)(
      `${name} releases earlier buffers on allocation failure %i and recovers`,
      (stage) => {
        const { mod, verify } = fixture(stage);
        expect(() => run(mod)).toThrow(expect.objectContaining({ code: "RENDER_FAILED" }));
        verify(stage - 1);
        expect(run(mod)).toEqual(expected);
        verify(count, output);
      },
    );
  }

  it("releases workbook bytes if serializing options fails", () => {
    const { mod, verify } = fixture();
    const badOpts = {
      toJSON() {
        throw new Error("Serialization failed");
      },
    } as unknown as Parameters<typeof parseXlsxWorkbookWithWasm>[2];
    expect(() => parseXlsxWorkbookWithWasm(archive, "book.xlsx", badOpts, mod)).toThrow(
      "Serialization failed",
    );
    verify(2);
    expect(parseXlsxWorkbookWithWasm(archive, "book.xlsx", undefined, mod)).toEqual({
      ok: true,
      workbook: sheet,
    });
    verify(2, [outputPtr]);
  });

  it("releases the Rust string and both inputs when parsing the output fails", () => {
    const { mod, verify } = fixture();
    vi.spyOn(mod, "UTF8ToString").mockReturnValueOnce("{");
    expect(() => parseDocxStreamWithWasm("문서", "<body/>", mod)).toThrow(SyntaxError);
    verify(2, [outputPtr]);
    expect(parseDocxStreamWithWasm("문서", "<body/>", mod)).toEqual(doc);
    verify(2, [outputPtr]);
  });

  it("releases Rust heatmap bytes and all scratch buffers if copying fails", () => {
    const { mod, verify } = fixture();
    vi.spyOn(mod.HEAPU8, "slice").mockImplementationOnce(() => {
      throw new Error("Copy failed");
    });
    expect(() => heatmap(mod)).toThrow("Copy failed");
    verify(4, [outputPtr, 4]);
    expect(heatmap(mod)?.heatmap).toEqual(new Uint8ClampedArray(after));
    verify(4, [outputPtr, 4]);
  });
});
