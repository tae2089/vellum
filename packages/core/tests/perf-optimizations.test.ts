// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDicomWindowLevel } from "../src/adapters/dicom-adapter.js";
import { parseDxfEntities } from "../src/adapters/dxf-parser.js";
import {
  parseXlsxSharedStringsWithFallback,
  tryParseDocxStreamWithWasm,
  tryParsePptxSlideWithWasm,
  tryParseXlsxSheetWithWasm,
} from "../src/adapters/office-wasm-helpers.js";
import { decodeTiffPageDescriptor } from "../src/adapters/tiff-adapter.js";
import { diffPageTexts } from "../src/document-diff.js";
import { VellumEngine } from "../src/engine.js";
import { readBlobInChunks } from "../src/local-file-chunk-reader.js";
import { rc4Transform } from "../src/pdf-crypto.js";
import type { DocumentAdapter, LoadProgress } from "../src/types.js";
import { type BinaryWasmExports, setBinaryWasmModule } from "../src/worker/binary-wasm-bridge.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  type OoxmlWasmExports,
  setOfficeWasmModule,
} from "../src/worker/office-wasm-bridge.js";

function createMockWasmHeap(initialBytes = 2 * 1024 * 1024) {
  let heap = new Uint8Array(initialBytes);
  let cursor = 16;
  const strings = new Map<number, string>();
  let nextStrPtr = 0x70000000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const malloc = (size: number): number => {
    const align = 8;
    const ptr = Math.ceil(cursor / align) * align;
    cursor = ptr + Math.max(1, size);
    if (cursor > heap.byteLength) {
      const next = new Uint8Array(cursor * 2);
      next.set(heap);
      heap = next;
    }
    return ptr;
  };
  const writeString = (val: string): number => {
    const ptr = nextStrPtr++;
    strings.set(ptr, val);
    return ptr;
  };
  const readUtf8 = (ptr: number): string => {
    const stored = strings.get(ptr);
    if (stored !== undefined) return stored;
    let end = ptr;
    while (end < heap.byteLength && heap[end] !== 0) end++;
    return decoder.decode(heap.subarray(ptr, end));
  };
  const writeOutBytes = (outLenPtr: number, bytes: Uint8Array): number => {
    const outPtr = malloc(bytes.byteLength);
    heap.set(bytes, outPtr);
    new DataView(heap.buffer).setUint32(outLenPtr, bytes.byteLength, true);
    return outPtr;
  };

  return {
    get HEAPU8() {
      return heap;
    },
    _malloc: malloc,
    _free: () => {},
    stringToUTF8: (str: string, outPtr: number, maxBytes: number) => {
      const encoded = encoder.encode(str);
      const len = Math.min(encoded.byteLength, maxBytes - 1);
      heap.set(encoded.subarray(0, len), outPtr);
      heap[outPtr + len] = 0;
    },
    UTF8ToString: readUtf8,
    _vellum_rs_free_string: (ptr: number) => {
      strings.delete(ptr);
    },
    _vellum_rs_free_bytes: () => {},
    writeString,
    writeOutBytes,
  };
}

afterEach(() => {
  setOfficeWasmModule(null);
  setBinaryWasmModule(null);
});

describe("Office WASM adapter helpers", () => {
  it("routes large sharedStrings XML to WASM and falls back below threshold", () => {
    const heap = createMockWasmHeap();
    const parseSs = vi.fn(() => heap.writeString(JSON.stringify(["wasm-alpha", "wasm-beta"])));
    setOfficeWasmModule({
      ...heap,
      _vellum_rs_parse_xlsx_shared_strings_xml: parseSs,
    } as unknown as OoxmlWasmExports);

    const small = "<sst><si><t>local</t></si></sst>";
    expect(parseXlsxSharedStringsWithFallback(small)).toEqual(["local"]);
    expect(parseSs).not.toHaveBeenCalled();

    const large = `<sst>${"<si><t>x</t></si>".repeat(5000)}</sst>`;
    expect(large.length).toBeGreaterThanOrEqual(DEFAULT_OOXML_WASM_THRESHOLD_BYTES);
    expect(parseXlsxSharedStringsWithFallback(large)).toEqual(["wasm-alpha", "wasm-beta"]);
    expect(parseSs).toHaveBeenCalledTimes(1);
  });

  it("routes large XLSX sheet, DOCX body, and PPTX slide XML via WASM with clean fallbacks", () => {
    const heap = createMockWasmHeap();
    const sheetFn = vi.fn(() =>
      heap.writeString(
        JSON.stringify({
          rows: 4,
          cols: 1,
          cells: [{ row: 0, col: 0, ref: "A1", value: "42", rawType: "n" }],
          merges: [],
          hiddenRows: [1, 2],
          rowHeights: [[0, 40]],
          truncatedCells: false,
          omittedCellCount: 0,
        }),
      ),
    );
    const docxFn = vi.fn(() =>
      heap.writeString(
        JSON.stringify({
          title: "Doc",
          blocks: [
            {
              kind: "paragraph",
              runs: [
                {
                  text: "From WASM",
                  hyperlinkId: "rIdLink",
                  style: { bold: true, italic: false, underline: false, strike: false },
                },
              ],
              headingLevel: 1,
              align: "center",
              imageRefs: ["rIdImg1"],
            },
            { kind: "pageBreak" },
            {
              kind: "table",
              rows: [["Cell A", "Cell B"]],
            },
          ],
          truncated: false,
        }),
      ),
    );
    const pptxFn = vi.fn(() =>
      heap.writeString(
        JSON.stringify({
          slideIndex: 0,
          textBoxes: [{ x: 10, y: 10, width: 100, height: 40, paragraphs: ["Slide WASM"] }],
          tables: [],
          images: [
            {
              x: 0,
              y: 0,
              width: 80,
              height: 60,
              embedId: "rIdImg",
              srcRect: { l: 0.1, t: 0, r: 0.1, b: 0 },
            },
          ],
          connectors: [
            { x: 0, y: 0, width: 50, height: 10, strokeColor: "#FF0000", strokeWidth: 2 },
          ],
        }),
      ),
    );
    setOfficeWasmModule({
      ...heap,
      _vellum_rs_parse_xlsx_sheet_xml: sheetFn,
      _vellum_rs_parse_docx_stream_xml: docxFn,
      _vellum_rs_parse_pptx_slide_xml: pptxFn,
    } as unknown as OoxmlWasmExports);

    const pad = " ".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES);
    const ws = tryParseXlsxSheetWithWasm(
      "Sheet1",
      `<worksheet>${pad}</worksheet>`,
      [],
      { xfs: [], customFormats: new Map() },
      false,
      1000,
      { widths: new Map(), widthRanges: [], hiddenCols: new Set(), hiddenRanges: [] },
    );
    expect(ws?.sheet.cells.get("0:0")?.value).toBe("42");
    expect(sheetFn).toHaveBeenCalledTimes(1);

    // Hidden rows and custom row heights now route directly through Rust WASM
    const summary = { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 };
    const wsHidden = tryParseXlsxSheetWithWasm(
      "Sheet1",
      `<worksheet><row hidden="1"/>${pad}</worksheet>`,
      [],
      { xfs: [], customFormats: new Map() },
      false,
      1000,
      { widths: new Map(), widthRanges: [], hiddenCols: new Set(), hiddenRanges: [] },
      summary,
    );
    expect(wsHidden?.sheet.hiddenRows).toEqual(new Set([1, 2]));
    expect(wsHidden?.sheet.rowHeights?.get(0)).toBe(40);
    expect(summary.hiddenRowCount).toBe(2);

    const rels = new Map([
      ["rIdLink", { target: "https://example.com", type: "hyperlink" }],
      ["rIdImg1", { target: "media/img1.png", type: "image" }],
    ]);
    const docxBlocks = tryParseDocxStreamWithWasm("Doc", `<w:body>${pad}</w:body>`, rels);
    expect(docxBlocks?.[0]).toMatchObject({
      kind: "paragraph",
      spaceAfter: 6,
      defaultFontSize: 11,
      runs: [expect.objectContaining({ text: "From WASM", hyperlink: "https://example.com" })],
    });
    expect(docxBlocks?.[1]).toMatchObject({
      kind: "image",
      mediaPath: "word/media/img1.png",
    });
    expect(docxBlocks?.[2]).toEqual({ kind: "pageBreak" });
    expect(docxBlocks?.[3]).toMatchObject({
      kind: "table",
      rows: [
        [
          {
            paragraphs: [expect.objectContaining({ spaceAfter: 6, defaultFontSize: 11 })],
          },
          {
            paragraphs: [expect.objectContaining({ spaceAfter: 6, defaultFontSize: 11 })],
          },
        ],
      ],
    });
    expect(docxFn).toHaveBeenCalledTimes(1);
    expect(
      tryParseDocxStreamWithWasm("Doc", `<w:body><w:hyperlink/>${pad}</w:body>`, rels),
    ).not.toBeNull();
    expect(
      tryParseDocxStreamWithWasm("Doc", `<w:body><w:footnoteReference/>${pad}</w:body>`, rels),
    ).toBeNull();

    const pptxRels = new Map([["rIdImg", "ppt/media/pic1.png"]]);
    const pptxSlide = tryParsePptxSlideWithWasm(0, `<p:sld>${pad}</p:sld>`, "#ffffff", pptxRels);
    expect(pptxSlide?.title).toBe("Slide WASM");
    expect(pptxSlide?.images[0]).toMatchObject({
      mediaPath: "ppt/media/pic1.png",
      srcRect: { l: 0.1, t: 0, r: 0.1, b: 0 },
    });
    expect(pptxSlide?.connectors?.[0]).toMatchObject({
      strokeColor: "#FF0000",
      strokeWidth: 2,
    });
    expect(pptxFn).toHaveBeenCalledTimes(1);
    const forcedSmall = tryParsePptxSlideWithWasm(0, "<p:sld/>", "#fff", pptxRels, true);
    expect(forcedSmall?.title).toBe("Slide WASM");
    expect(pptxFn).toHaveBeenCalledTimes(2);
    expect(
      tryParsePptxSlideWithWasm(0, `<p:sld><c:chart/>${pad}</p:sld>`, "#fff", pptxRels),
    ).toBeNull();
  });
});

describe("Binary WASM adapter helpers", () => {
  it("routes large text diff, DICOM 16-bit LUT, DXF, TIFF, and RC4 to WASM", () => {
    const heap = createMockWasmHeap(4 * 1024 * 1024);
    const diffFn = vi.fn(() =>
      heap.writeString(
        JSON.stringify({
          ops: [{ kind: "equal", value: "a" }],
          addedCount: 0,
          removedCount: 0,
          unchangedCount: 1,
          changeRatio: 0,
        }),
      ),
    );
    const lutFn = vi.fn(
      (
        _px: number,
        _w: number,
        _h: number,
        _wc: number,
        _ww: number,
        _s: number,
        _i: number,
        _m: number,
        outLenPtr: number,
      ) => heap.writeOutBytes(outLenPtr, new Uint8Array(128 * 128 * 4).fill(99)),
    );
    const dxfFn = vi.fn(() =>
      heap.writeString(
        JSON.stringify({
          entities: [{ kind: "line", layer: "L1", x1: 0, y1: 0, x2: 10, y2: 20 }],
          layers: ["L1"],
          truncated: false,
        }),
      ),
    );
    const tiffFn = vi.fn(() =>
      heap.writeString(
        JSON.stringify({
          pageIndex: 0,
          pageCount: 1,
          width: 2,
          height: 2,
          rgba: new Array(16).fill(255),
        }),
      ),
    );
    const rc4Fn = vi.fn((_k: number, _kl: number, _d: number, dataLen: number, outLenPtr: number) =>
      heap.writeOutBytes(outLenPtr, new Uint8Array(dataLen).fill(0xaa)),
    );
    setBinaryWasmModule({
      ...heap,
      _vellum_rs_diff_text_lines_json: diffFn,
      _vellum_rs_apply_dicom_lut16_rgba: lutFn,
      _vellum_rs_parse_dxf_stream_json: dxfFn,
      _vellum_rs_decode_tiff_page_json: tiffFn,
      _vellum_rs_encrypt_rc4: rc4Fn,
    } as unknown as BinaryWasmExports);

    const bigText = "line\n".repeat(8000);
    expect(diffPageTexts(bigText, bigText, 2).unchangedCount).toBe(1);
    expect(diffFn).toHaveBeenCalledTimes(1);

    const dicomOut = applyDicomWindowLevel(
      {
        rows: 128,
        columns: 128,
        bitsAllocated: 16,
        samplesPerPixel: 1,
        photometricInterpretation: "MONOCHROME2",
        rescaleSlope: 1,
        rescaleIntercept: 0,
        rawPixels: new Uint16Array(128 * 128),
      },
      128,
      256,
    );
    expect(dicomOut[0]).toBe(99);
    expect(lutFn).toHaveBeenCalledTimes(1);

    const dxfOut = parseDxfEntities(`0\nLINE\n${" ".repeat(40_000)}`);
    expect(dxfOut).toEqual([{ kind: "line", layer: "L1", x1: 0, y1: 0, x2: 10, y2: 20 }]);
    expect(dxfFn).toHaveBeenCalledTimes(1);

    const tiffOut = decodeTiffPageDescriptor(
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
    expect(tiffOut.rgba[0]).toBe(255);
    expect(tiffFn).toHaveBeenCalledTimes(1);

    const rc4Out = rc4Transform(new Uint8Array([1, 2, 3]), new Uint8Array(40_000));
    expect(rc4Out[0]).toBe(0xaa);
    expect(rc4Fn).toHaveBeenCalledTimes(1);
  });
});

describe("readBlobInChunks and maxDocumentBytes", () => {
  it("reads blobs across multiple chunks and reports progress", async () => {
    const payload = new Uint8Array(300_000);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
    const blob = new Blob([payload]);
    const events: LoadProgress[] = [];

    const out = await readBlobInChunks(blob, {
      maxDocumentBytes: 1024 * 1024,
      chunkSize: 64 * 1024,
      onProgress: (p) => events.push(p),
    });
    expect(out.byteLength).toBe(payload.byteLength);
    expect(out.every((v, i) => v === payload[i])).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.at(-1)?.ratio).toBe(1);
  });

  it("throws FETCH_FAILED with maxDocumentBytes when blob exceeds limit", async () => {
    const blob = new Blob([new Uint8Array(2048)]);
    await expect(readBlobInChunks(blob, { maxDocumentBytes: 1024 })).rejects.toMatchObject({
      code: "FETCH_FAILED",
      details: expect.objectContaining({ maxDocumentBytes: 1024, sizeBytes: 2048 }),
    });
  });

  it("aborts cleanly when AbortSignal fires before reading", async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error("user cancelled"));
    const blob = new Blob([new Uint8Array(1024)]);
    await expect(
      readBlobInChunks(blob, { maxDocumentBytes: 2048, signal: ctrl.signal }),
    ).rejects.toThrow("user cancelled");
  });

  it("applies EngineOptions.maxDocumentBytes in VellumEngine.load", async () => {
    const stubAdapter: DocumentAdapter = {
      id: "stub",
      canHandle: () => true,
      load: async () => ({
        title: "ok",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [],
        outline: [],
      }),
      renderPage: async () => {},
      dispose: () => {},
    };
    const engine = new VellumEngine({ adapters: [stubAdapter], maxDocumentBytes: 16 });
    await expect(engine.load(new Uint8Array(32))).rejects.toMatchObject({
      code: "FETCH_FAILED",
      details: expect.objectContaining({ maxDocumentBytes: 16, sizeBytes: 32 }),
    });
    engine.dispose();
  });
});
