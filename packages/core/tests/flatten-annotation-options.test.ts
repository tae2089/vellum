import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import type { PageInfo, SaveDocumentOptions } from "../src/types.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const pages: PageInfo[] = [0, 1].map((pageIndex) => ({
  pageIndex,
  width: 600,
  height: 800,
  rotation: 0,
}));
const highlight: Annotation = {
  id: "highlight",
  pageIndex: 1,
  rect: { x: 0.25, y: 0.25, width: 0.5, height: 0.125 },
  color: { r: 245, g: 215, b: 55, a: 128 },
  author: null,
  createdAt: null,
  kind: { type: "highlight", quads: [] },
};
const pendingRedaction: Annotation = {
  ...highlight,
  id: "pending",
  pageIndex: 0,
  kind: { type: "redact", overlayText: null, applied: false },
};

const original = 1;
const copy = 2;

// The real PDF writer callback receives three counters from the PDFium fixture:
// pages flattened, new page objects inserted, new editable annotations created.
function fixture() {
  const heap = new Uint8Array(4096);
  let next = 64;
  const source = new Uint8Array(3);
  const state = new Uint8Array(3);
  let write: (writer: number, data: number, size: number) => number;
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI symbols
  const api = {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    HEAPF32: new Float32Array(heap.buffer),
    _malloc(size: number) {
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      return ptr;
    },
    _free: vi.fn(),
    addFunction(callback: typeof write) {
      write = callback;
      return 1;
    },
    removeFunction: vi.fn(),
    _FPDF_SaveAsCopy(doc: number, writer: number) {
      heap.set(doc === copy ? state : source, 8);
      return write(writer, 8, state.length);
    },
    _FPDF_LoadMemDocument(ptr: number, size: number) {
      state.set(heap.subarray(ptr, ptr + size));
      return copy;
    },
    _FPDF_CloseDocument: vi.fn(),
    _FPDF_LoadPage: (doc: number, index: number) => (doc === copy ? 10 + index : 0),
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_Flatten: vi.fn(() => {
      state[0]++;
      return 1;
    }),
    _FPDFPageObj_CreateNewRect: () => 31,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPath_SetDrawMode: () => 1,
    _FPDFPage_InsertObject: vi.fn(() => {
      state[1]++;
    }),
    _FPDFPage_CreateAnnot: vi.fn(() => {
      state[2]++;
      return 32;
    }),
    _FPDFAnnot_SetRect: () => 1,
    _FPDFAnnot_SetColor: () => 1,
    _FPDFAnnot_SetStringValue: () => 1,
    _FPDFPage_CloseAnnot: vi.fn(),
    _FPDFPage_GenerateContent: vi.fn(() => 1),
  };
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI symbols
  const pdfium = api as unknown as PdfiumModule;
  function save(options?: SaveDocumentOptions) {
    const annotations = [pendingRedaction, highlight];
    return new Uint8Array(bakeAnnotationsAndSave(pdfium, original, pages, annotations, options));
  }
  return { api, save };
}

describe("saveDocument annotation inclusion (#1539)", () => {
  it.each([
    { options: {}, expected: [0, 0, 0] },
    { options: { includeAnnotations: false }, expected: [0, 0, 0] },
    { options: { includeAnnotations: true }, expected: [0, 0, 1] },
    { options: { flatten: false }, expected: [0, 0, 0] },
    { options: { flatten: false, includeAnnotations: false }, expected: [0, 0, 0] },
    { options: { flatten: false, includeAnnotations: true }, expected: [0, 0, 1] },
    { options: { flatten: true }, expected: [2, 1, 0] },
    { options: { flatten: true, includeAnnotations: false }, expected: [2, 0, 0] },
    { options: { flatten: true, includeAnnotations: true }, expected: [2, 1, 0] },
  ])("exports $options without painting a pending redaction", ({ options, expected }) => {
    const { api, save } = fixture();
    expect([...save(Object.freeze(options))]).toEqual(expected);
    const [flattened, baked, editable] = expected;
    expect(api._FPDFPage_Flatten.mock.calls).toEqual(
      flattened
        ? [
            [10, 0],
            [11, 0],
          ]
        : [],
    );
    expect(api._FPDFPage_InsertObject.mock.calls).toEqual(baked ? [[11, 31]] : []);
    expect(api._FPDFPage_CreateAnnot.mock.calls).toEqual(editable ? [[11, 9]] : []);
    expect(api._FPDFPage_GenerateContent).toHaveBeenCalledTimes(flattened || editable);
    expect(api._FPDF_CloseDocument.mock.calls).toEqual(flattened || editable ? [[copy]] : []);
  });

  it("treats undefined as omitted and leaves the original unchanged for a later plain save", () => {
    const { save } = fixture();
    expect([...save({ flatten: true, includeAnnotations: undefined })]).toEqual([2, 1, 0]);
    expect([...save()]).toEqual([0, 0, 0]);
    expect([...save({ includeAnnotations: true })]).toEqual([0, 0, 1]);
  });
});
