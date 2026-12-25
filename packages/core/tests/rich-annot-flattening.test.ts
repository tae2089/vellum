import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import {
  type AppearancePdfiumModule,
  buildArrowObjects,
  buildCloudRectObjects,
  createImageObjFromRgba,
  isNonAsciiText,
} from "../src/worker/pdfium-annot-appearance.js";
import { createAnnotationPageObjects } from "../src/worker/pdfium-annot-objects.js";

function makeMockPdfium() {
  const mem = new Uint8Array(64 * 1024);
  let nextPtr = 64;
  const lineTos: Array<[number, number]> = [];
  const moveTos: Array<[number, number]> = [];
  const beziers: Array<number[]> = [];
  const setMatrix = vi.fn();
  const setBitmap = vi.fn(() => 1);
  const setText = vi.fn(() => 1);

  // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
  const mod = {
    HEAPU8: mem,
    HEAP32: new Int32Array(mem.buffer),
    HEAPF32: new Float32Array(mem.buffer),
    HEAPF64: new Float64Array(mem.buffer),
    _malloc: (s: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + Math.max(8, s);
      return p;
    },
    _free: () => {},
    _FPDFPageObj_CreateNewPath: () => 10,
    _FPDFPath_MoveTo: (_p: number, x: number, y: number) => {
      moveTos.push([x, y]);
      return 1;
    },
    _FPDFPath_LineTo: (_p: number, x: number, y: number) => {
      lineTos.push([x, y]);
      return 1;
    },
    _FPDFPath_BezierTo: (_p: number, ...coords: number[]) => {
      beziers.push(coords);
      return 1;
    },
    _FPDFPath_Close: () => 1,
    _FPDFPageObj_SetStrokeColor: () => 1,
    _FPDFPageObj_SetStrokeWidth: () => 1,
    _FPDFPath_SetDrawMode: () => {},
    _FPDFPageObj_NewImageObj: () => 20,
    _FPDFBitmap_CreateEx: () => 30,
    _FPDFBitmap_Destroy: () => {},
    _FPDFImageObj_SetBitmap: setBitmap,
    _FPDFImageObj_SetMatrix: setMatrix,
    _FPDFPageObj_Destroy: () => {},
    _FPDFPageObj_NewTextObj: () => 40,
    _FPDFText_SetText: setText,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPageObj_Transform: () => {},
  } as unknown as AppearancePdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
  return { mod, lineTos, moveTos, beziers, setMatrix, setBitmap, setText };
}

describe("Slice 27.1 rich annotation flattening (#345)", () => {
  it("draws arrow shaft plus geometric arrowhead wings", () => {
    const { mod, moveTos, lineTos } = makeMockPdfium();
    const objs = buildArrowObjects(
      mod,
      { x: 10, y: 10 },
      { x: 110, y: 10 },
      { r: 255, g: 0, b: 0, a: 255 },
      2,
    );
    expect(objs).toEqual([10]);
    expect(moveTos.length).toBe(1);
    expect(lineTos.length).toBe(3);
  });

  it("draws scalloped Bezier cloud arcs around all 4 edges", () => {
    const { mod, beziers } = makeMockPdfium();
    const objs = buildCloudRectObjects(
      mod,
      { left: 0, bottom: 0, right: 100, top: 60 },
      { r: 0, g: 0, b: 255, a: 255 },
      1.5,
    );
    expect(objs).toEqual([10]);
    expect(beziers.length).toBeGreaterThanOrEqual(12);
  });

  it("embeds decoded RGBA raster images for signature/stamp annotations", () => {
    const { mod, setBitmap, setMatrix } = makeMockPdfium();
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 255,
    ]);
    const obj = createImageObjFromRgba(
      mod,
      1,
      { left: 20, bottom: 30, right: 120, top: 80 },
      { width: 2, height: 2, rgba },
    );
    expect(obj).toBe(20);
    expect(setBitmap).toHaveBeenCalledTimes(1);
    expect(setMatrix).toHaveBeenCalledWith(20, 100, 0, 0, 50, 20, 30);

    const sig: Annotation = {
      id: "sig-1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: "Alice",
      createdAt: null,
      kind: { type: "signature", imageDataUrl: "data:image/png;base64,AAAA" },
    };
    const decoded = new Map([["data:image/png;base64,AAAA", { width: 2, height: 2, rgba }]]);
    const objs = createAnnotationPageObjects(
      mod,
      1,
      1,
      { pageIndex: 0, width: 612, height: 792, rotation: 0 },
      sig,
      decoded,
    );
    expect(objs).toEqual([20]);
  });

  it("detects non-ASCII CJK text and rejects silent stripping without a Unicode rasterizer (#394)", () => {
    expect(isNonAsciiText("한글 메모")).toBe(true);
    expect(isNonAsciiText("Hello")).toBe(false);
    const { mod, setText } = makeMockPdfium();
    const note: Annotation = {
      id: "ft-kr",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
      color: { r: 255, g: 200, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "freeText", text: "한글 전용", fontSize: 12 },
    };
    expect(() =>
      createAnnotationPageObjects(
        mod,
        1,
        1,
        { pageIndex: 0, width: 612, height: 792, rotation: 0 },
        note,
      ),
    ).toThrow(/Cannot flatten non-ASCII annotation text/);
    expect(setText).not.toHaveBeenCalled();
  });
});
