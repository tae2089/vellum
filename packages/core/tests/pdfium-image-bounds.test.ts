import { describe, expect, it, vi } from "vitest";
import type { NormalizedRect } from "../src/types.js";
import {
  type PdfiumImageEditBindings,
  transformPageImageObject,
} from "../src/worker/pdfium-image-edit.js";

const valid = { left: 0.25, top: 0.5, width: 0.5, height: 0.25 };

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
function imagePage() {
  const heap = new ArrayBuffer(1024);
  let cursor = 16;
  const pdfium = {
    HEAPF32: new Float32Array(heap),
    HEAPF64: new Float64Array(heap),
    _malloc: vi.fn((size: number) => {
      const ptr = cursor;
      cursor += size;
      return ptr;
    }),
    _free: vi.fn(),
    _FPDF_LoadPage: vi.fn(() => 10),
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_GetObject: vi.fn(() => 20),
    _FPDFPageObj_GetType: vi.fn(() => 3),
    _FPDFImageObj_SetMatrix: vi.fn(() => 1),
    _FPDFPageObj_SetMatrix: vi.fn(() => 1),
    _FPDFPage_GenerateContent: vi.fn(),
  } as unknown as PdfiumImageEditBindings;
  function apply(rect: NormalizedRect) {
    return transformPageImageObject(pdfium, 1, 0, 0, rect, 600, 800);
  }
  function expectUnchanged() {
    expect(pdfium._FPDFImageObj_SetMatrix).not.toHaveBeenCalled();
    expect(pdfium._FPDFPageObj_SetMatrix).not.toHaveBeenCalled();
    expect(pdfium._FPDFPage_GenerateContent).not.toHaveBeenCalled();
  }
  return { pdfium, apply, expectUnchanged };
}

function useRotatedCropBox(pdfium: PdfiumImageEditBindings) {
  Object.assign(pdfium, {
    _FPDF_DeviceToPage(
      _page: number,
      _startX: number,
      _startY: number,
      sizeX: number,
      sizeY: number,
      _rotation: number,
      deviceX: number,
      deviceY: number,
      xPtr: number,
      yPtr: number,
    ) {
      // The C API takes integer device coordinates. Rotate and shift by the crop origin.
      pdfium.HEAPF64[xPtr >> 3] = 30 + (Math.trunc(deviceY) / sizeY) * 600;
      pdfium.HEAPF64[yPtr >> 3] = 40 + (Math.trunc(deviceX) / sizeX) * 800;
      return 1;
    },
  });
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

describe("PDF image transform bounds (#1631)", () => {
  it.each(["left", "top", "width", "height"])(
    "rejects missing or invalid %s before opening the page",
    (field) => {
      const { pdfium, apply, expectUnchanged } = imagePage();
      const values: unknown[] = [undefined, null, "", " ", NaN, Infinity, -Infinity];
      if (field === "width" || field === "height") values.push(0, -0, -0.1);
      for (const value of values) {
        expect(apply({ ...valid, [field]: value })).toBe(false);
      }
      expect(pdfium._FPDF_LoadPage).not.toHaveBeenCalled();
      expect(pdfium._malloc).not.toHaveBeenCalled();
      expectUnchanged();
      expect(apply(valid)).toBe(true);
    },
  );

  it("allows negative origins and extents larger than the page", () => {
    const { pdfium, apply } = imagePage();
    expect(apply({ left: -0.25, top: -0.5, width: 1.25, height: 1.75 })).toBe(true);
    expect(pdfium._FPDFImageObj_SetMatrix).toHaveBeenCalledWith(20, 750, 0, 0, 1400, -150, -200);
    expect(pdfium._FPDFPage_GenerateContent).toHaveBeenCalledWith(10);
  });

  it("preserves positive dimensions below one PDF point", () => {
    const { pdfium, apply } = imagePage();
    expect(apply({ left: 0, top: 0, width: 0.5 / 600, height: 0.5 / 800 })).toBe(true);
    expect(pdfium._FPDFImageObj_SetMatrix).toHaveBeenCalledWith(20, 0.5, 0, 0, 0.5, 0, 799.5);
  });

  it.each(["width", "height"])(
    "leaves the image intact when projected %s is non-finite",
    (field) => {
      const { pdfium, apply, expectUnchanged } = imagePage();
      expect(apply({ ...valid, [field]: Number.MAX_VALUE })).toBe(false);
      expectUnchanged();
      expect(pdfium._FPDF_ClosePage).toHaveBeenCalledWith(10);
    },
  );

  it.each(["width", "height"])("rejects %s lost to integer device projection", (field) => {
    const { pdfium, apply, expectUnchanged } = imagePage();
    useRotatedCropBox(pdfium);
    expect(apply({ ...valid, [field]: 0.00001 })).toBe(false);
    expectUnchanged();
    expect(pdfium._FPDF_ClosePage).toHaveBeenCalledWith(10);
    expect(pdfium._free).toHaveBeenCalledTimes(2);
  });

  it("preserves the image rotation on a rotated and cropped page with the generic setter", () => {
    const { pdfium, apply } = imagePage();
    useRotatedCropBox(pdfium);
    delete pdfium._FPDFImageObj_SetMatrix;
    pdfium._FPDFPageObj_GetBounds = (_obj, ptr) => {
      pdfium.HEAPF32.set([100, 200, 200, 400], ptr >> 2);
      return 1;
    };
    pdfium._FPDFPageObj_GetMatrix = (_obj, ptr) => {
      pdfium.HEAPF32.set([0, 200, -100, 0, 200, 200], ptr >> 2);
      return 1;
    };
    const matrix: number[] = [];
    pdfium._FPDFPageObj_SetMatrix = (_obj, ptr) => {
      matrix.push(...pdfium.HEAPF32.subarray(ptr >> 2, (ptr >> 2) + 6));
      return 1;
    };
    expect(apply(valid)).toBe(true);
    expect(matrix).toEqual([0, 400, -150, 0, 480, 240]);
    expect(pdfium._FPDFPage_GenerateContent).toHaveBeenCalledTimes(1);
    expect(pdfium._FPDF_ClosePage).toHaveBeenCalledWith(10);
  });
});
