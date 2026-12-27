import { describe, expect, it, vi } from "vitest";
import type { Annotation, AnnotationPoint } from "../src/annotation-types.js";
import type { PageInfo } from "../src/types.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const page: PageInfo = { pageIndex: 0, width: 640, height: 420, rotation: 0 };
const dot = [{ x: 0.25, y: 0.5 }];
const line = [
  { x: 0.5, y: 0.2 },
  { x: 0.75, y: 0.2 },
];
const anotherDot = [{ x: 0.75, y: 0.75 }];

function ink(strokes: AnnotationPoint[][], strokeWidth = 12): Annotation {
  return {
    id: "ink",
    pageIndex: 0,
    rect: { x: 0.25, y: 0.5, width: 0.005, height: 0.005 },
    color: { r: 20, g: 74, b: 180, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "ink", strokes, strokeWidth },
  };
}

// biome-ignore-start lint/style/useNamingConvention: Emscripten and PDFium ABI symbols
function fixture(rejectAppendAt = 0) {
  const heap = new Uint8Array(16384);
  const floats = new Float32Array(heap.buffer);
  const allocations = new Set<number>();
  const owned = new Set<number>();
  const appended: number[] = [];
  const destroyed: number[] = [];
  const points: number[][] = [];
  const rects: number[][] = [];
  let offset = 128;
  let nextPath = 10;
  let attempts = 0;
  let write: (...args: number[]) => number;
  heap.set([1, 2, 3], 8);
  const api = {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    HEAPF32: floats,
    _malloc(size: number) {
      const ptr = offset;
      offset += Math.ceil(size / 8) * 8;
      allocations.add(ptr);
      return ptr;
    },
    _free(ptr: number) {
      expect(allocations.delete(ptr)).toBe(true);
    },
    addFunction: vi.fn((fn: typeof write) => {
      write = fn;
      return 1;
    }),
    removeFunction: vi.fn(),
    _FPDF_SaveAsCopy: vi.fn(() => write(0, 8, 3)),
    _FPDF_LoadMemDocument: vi.fn(() => 2),
    _FPDF_CloseDocument: vi.fn(),
    _FPDF_LoadPage: vi.fn(() => 3),
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_CreateAnnot: vi.fn(() => 4),
    _FPDFPage_CloseAnnot: vi.fn(),
    _FPDFAnnot_SetRect: vi.fn((_annot: number, ptr: number) => {
      rects.push(Array.from(floats.subarray(ptr >> 2, (ptr >> 2) + 4)));
      return 1;
    }),
    _FPDFAnnot_SetColor: () => 1,
    _FPDFAnnot_SetStringValue: () => 1,
    _FPDFAnnot_SetBorder: vi.fn(() => 1),
    _FPDFAnnot_AddInkStroke: vi.fn((_annot: number, ptr: number, count: number) => {
      points.push(Array.from(floats.subarray(ptr >> 2, (ptr >> 2) + count * 2)));
      return points.length - 1;
    }),
    _FPDFPageObj_CreateNewPath: vi.fn(() => {
      owned.add(++nextPath);
      return nextPath;
    }),
    _FPDFPageObj_SetLineJoin: vi.fn(() => 1),
    _FPDFPageObj_SetLineCap: vi.fn(() => 1),
    _FPDFPath_BezierTo: vi.fn(() => 1),
    _FPDFPath_LineTo: () => 1,
    _FPDFPath_Close: () => 1,
    _FPDFPath_SetDrawMode: vi.fn(() => 1),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPageObj_SetStrokeColor: () => 1,
    _FPDFPageObj_SetStrokeWidth: () => 1,
    _FPDFPageObj_Destroy(id: number) {
      expect(owned.delete(id)).toBe(true);
      destroyed.push(id);
    },
    _FPDFAnnot_AppendObject: vi.fn((_annot: number, id: number) => {
      if (++attempts === rejectAppendAt) return 0;
      expect(owned.delete(id)).toBe(true);
      appended.push(id);
      return 1;
    }),
    _FPDFPage_Flatten: () => 1,
    _FPDFPage_InsertObject: vi.fn((_page: number, id: number) => {
      expect(owned.delete(id)).toBe(true);
    }),
    _FPDFPage_GenerateContent: vi.fn(() => 1),
  };

  function save(annotation: Annotation, flatten = false) {
    return bakeAnnotationsAndSave(api as unknown as PdfiumModule, 1, [page], [annotation], {
      includeAnnotations: true,
      flatten,
    });
  }

  function checkCleanup() {
    expect(allocations.size).toBe(0);
    expect(owned.size).toBe(0);
    expect(api.removeFunction).toHaveBeenCalledTimes(api.addFunction.mock.calls.length);
    expect(api._FPDF_CloseDocument).toHaveBeenCalledTimes(
      api._FPDF_LoadMemDocument.mock.calls.length,
    );
    expect(api._FPDF_ClosePage).toHaveBeenCalledTimes(api._FPDF_LoadPage.mock.calls.length);
    expect(api._FPDFPage_CloseAnnot).toHaveBeenCalledTimes(
      api._FPDFPage_CreateAnnot.mock.calls.length,
    );
  }

  function expectFailure(annotation: Annotation, flatten = false) {
    expect(() => save(annotation, flatten)).toThrowError(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    expect(api._FPDFPage_GenerateContent).not.toHaveBeenCalled();
    // Only the initial snapshot of the original document can have been saved.
    expect(api._FPDF_SaveAsCopy).toHaveBeenCalledTimes(1);
    checkCleanup();
  }

  return { api, points, rects, appended, destroyed, save, checkCleanup, expectFailure };
}

describe("PDFium ink dot export (#1424)", () => {
  it("accepts stroke index zero, skips empty strokes and includes every stroke in /Rect", () => {
    const f = fixture();
    f.save(ink([[], dot, [], line, []]));
    expect(f.api._FPDFPage_CreateAnnot).toHaveBeenCalledWith(3, 15);
    expect(f.points).toEqual([
      [160, 210],
      [320, 336, 480, 336],
    ]);
    expect(f.api._FPDFAnnot_AddInkStroke.mock.results.map((r) => r.value)).toEqual([0, 1]);
    expect(f.api._FPDFAnnot_SetBorder).toHaveBeenCalledWith(4, 0, 0, 12);
    expect(f.rects).toEqual([[154, 342, 486, 204]]);
    expect(f.appended).toEqual([11, 12]);
    expect(f.api._FPDFPageObj_SetLineJoin).toHaveBeenCalledExactlyOnceWith(12, 1);
    expect(f.api._FPDFPageObj_SetLineCap).toHaveBeenCalledExactlyOnceWith(12, 1);
    expect(f.destroyed).toEqual([]);
    f.checkCleanup();
  });

  it("uses the resolved width for the editable border, unclipped /Rect and filled disc", () => {
    const f = fixture();
    f.save(ink([dot], 0.0125));
    expect(f.api._FPDFAnnot_SetBorder).toHaveBeenCalledWith(4, 0, 0, 8);
    expect(f.rects).toEqual([[156, 214, 164, 206]]);
    expect(f.api._FPDFPageObj_CreateNewPath).toHaveBeenCalledWith(164, 210);
    expect(f.api._FPDFPath_BezierTo).toHaveBeenCalledTimes(4);
    expect(f.api._FPDFPageObj_SetFillColor).toHaveBeenCalledWith(11, 20, 74, 180, 255);
    expect(f.api._FPDFPath_SetDrawMode).toHaveBeenCalledWith(11, 2, 0);
    f.checkCleanup();
  });

  it("rejects stroke index -1 before creating appearance paths and releases the point buffer", () => {
    const f = fixture();
    f.api._FPDFAnnot_AddInkStroke.mockReturnValueOnce(-1);
    f.expectFailure(ink([dot, line]));
    expect(f.api._FPDFAnnot_AddInkStroke).toHaveBeenCalledTimes(1);
    expect(f.api._FPDFPageObj_CreateNewPath).not.toHaveBeenCalled();
  });

  it.each(["_FPDFAnnot_SetRect", "_FPDFAnnot_SetBorder"] as const)(
    "aborts editable export if %s fails",
    (method) => {
      const f = fixture();
      f.api[method].mockReturnValueOnce(0);
      f.expectFailure(ink([dot]));
      expect(f.api._FPDFAnnot_AddInkStroke).not.toHaveBeenCalled();
    },
  );

  it("destroys only the rejected and pending paths after a partial transfer to PDFium", () => {
    const f = fixture(2);
    f.expectFailure(ink([line, dot, anotherDot]));
    expect(f.api._FPDFAnnot_AppendObject).toHaveBeenCalledTimes(2);
    expect(f.appended).toEqual([11]);
    expect(f.destroyed).toEqual([12, 13]);
  });

  it.each([false, true])(
    "cleans up a partial disc and prior path on curve failure (flatten=%s)",
    (flatten) => {
      const f = fixture();
      f.api._FPDFPath_BezierTo.mockReturnValueOnce(1).mockReturnValueOnce(0);
      const annotation = ink([line, dot, anotherDot]);
      f.expectFailure(annotation, flatten);
      expect(f.api._FPDFAnnot_AppendObject).not.toHaveBeenCalled();
      expect(f.api._FPDFPage_InsertObject).not.toHaveBeenCalled();
      expect([...f.destroyed].sort((a, b) => a - b)).toEqual([11, 12]);
      f.save(annotation, flatten);
      const transfer = flatten ? f.api._FPDFPage_InsertObject : f.api._FPDFAnnot_AppendObject;
      expect(transfer).toHaveBeenCalledTimes(3);
      f.checkCleanup();
    },
  );
});
// biome-ignore-end lint/style/useNamingConvention: Emscripten and PDFium ABI symbols
