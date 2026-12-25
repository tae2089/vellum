import { describe, expect, it, vi } from "vitest";
import {
  extractPageTextObjects,
  type PdfiumTextEditBindings,
  replacePageTextObject,
} from "../src/worker/pdfium-content-edit.js";

function makeMockPdfium(setTextResult: number) {
  const heap = new Uint8Array(1024);
  const f32 = new Float32Array(heap.buffer);
  let cursor = 16;
  const freed: number[] = [];
  const sampleUtf16 = "Hello";

  // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
  const pdfium = {
    HEAPU8: heap,
    HEAPF32: f32,
    _malloc: vi.fn((size: number) => {
      const ptr = cursor;
      cursor += Math.ceil(size / 4) * 4;
      return ptr;
    }),
    _free: vi.fn((ptr: number) => freed.push(ptr)),
    _FPDF_LoadPage: vi.fn(() => 10),
    _FPDF_ClosePage: vi.fn(),
    _FPDFText_LoadPage: vi.fn(() => 20),
    _FPDFText_ClosePage: vi.fn(),
    _FPDFPage_CountObjects: vi.fn(() => 2),
    _FPDFPage_GetObject: vi.fn((_p: number, idx: number) => 100 + idx),
    _FPDFPageObj_GetType: vi.fn((obj: number) => (obj === 100 ? 1 : 3)),
    _FPDFPageObj_GetBounds: vi.fn((_obj: number, l: number, b: number, r: number, t: number) => {
      f32[l >> 2] = 60;
      f32[b >> 2] = 700;
      f32[r >> 2] = 240;
      f32[t >> 2] = 720;
      return 1;
    }),
    _FPDFTextObj_GetFontSize: vi.fn((_obj: number, sizePtr: number) => {
      f32[sizePtr >> 2] = 14;
      return 1;
    }),
    _FPDFTextObj_GetText: vi.fn((_obj: number, _tp: number, bufPtr: number, bufLen: number) => {
      const needed = (sampleUtf16.length + 1) * 2;
      if (bufPtr === 0 || bufLen === 0) return needed;
      for (let i = 0; i < sampleUtf16.length; i++) {
        const code = sampleUtf16.charCodeAt(i);
        heap[bufPtr + i * 2] = code & 0xff;
        heap[bufPtr + i * 2 + 1] = (code >> 8) & 0xff;
      }
      return needed;
    }),
    _FPDFPageObj_GetMatrix: vi.fn((_obj: number, ptr: number) => {
      const base = ptr >> 2;
      f32.set([1, 0, 0, 1, 60, 700], base);
      return 1;
    }),
    _FPDFPageObj_SetMatrix: vi.fn(),
    _FPDFText_SetText: vi.fn((obj: number) => (obj === 200 ? 1 : setTextResult)),
    _FPDFPageObj_NewTextObj: vi.fn(() => 200),
    _FPDFPage_InsertObject: vi.fn(),
    _FPDFPage_RemoveObject: vi.fn(),
    _FPDFPageObj_Destroy: vi.fn(),
    _FPDFPage_GenerateContent: vi.fn(),
  } as unknown as PdfiumTextEditBindings;
  // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

  return { pdfium, freed };
}

describe("pdfium-content-edit", () => {
  it("extracts text objects with decoded text, font size, matrix, and normalized bounds", () => {
    const { pdfium, freed } = makeMockPdfium(1);
    const items = extractPageTextObjects(pdfium, 1, 0, 600, 800);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      objectIndex: 0,
      pageIndex: 0,
      text: "Hello",
      fontSize: 14,
      matrix: [1, 0, 0, 1, 60, 700],
      rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.025 },
    });
    expect(freed.length).toBeGreaterThanOrEqual(4);
  });

  it("replaces text inline when embedded font supports glyphs", () => {
    const { pdfium } = makeMockPdfium(1);
    const res = replacePageTextObject(pdfium, 1, 0, 0, "Updated");
    expect(res).toEqual({ replaced: true, usedFallbackFont: false, newObjectIndex: 0 });
    expect(pdfium._FPDFPage_GenerateContent).toHaveBeenCalledTimes(1);
    expect(pdfium._FPDFPageObj_NewTextObj).not.toHaveBeenCalled();
  });

  it("falls back to standard Helvetica text object when subset font rejects replacement", () => {
    const { pdfium } = makeMockPdfium(0);
    const res = replacePageTextObject(pdfium, 1, 0, 0, "Fallback");
    expect(res).toEqual({ replaced: true, usedFallbackFont: true, newObjectIndex: 1 });
    expect(pdfium._FPDFPageObj_NewTextObj).toHaveBeenCalledTimes(1);
    expect(pdfium._FPDFPage_InsertObject).toHaveBeenCalledTimes(1);
    expect(pdfium._FPDFPage_RemoveObject).toHaveBeenCalledTimes(1);
    expect(pdfium._FPDFPageObj_Destroy).toHaveBeenCalledTimes(1);
  });
});
