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
  let objects = 2;
  const getColor = (_obj: number, ptr: number) => {
    new Uint32Array(heap.buffer, ptr, 4).set([0, 102, 153, 255]);
    return 1;
  };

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
    _FPDFPage_CountObjects: vi.fn(() => objects),
    _FPDFTextObj_GetFont: vi.fn((obj: number) => obj + 1),
    _FPDFFont_GetGlyphWidth: vi.fn(() => 1),
    _FPDFFont_GetGlyphPath: vi.fn(() => 88),
    _FPDFPageObj_GetFillColor: vi.fn(getColor),
    _FPDFPageObj_GetStrokeColor: vi.fn(getColor),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPageObj_SetStrokeColor: vi.fn(() => 1),
    _FPDFTextObj_GetTextRenderMode: vi.fn(() => 0),
    _FPDFTextObj_SetTextRenderMode: vi.fn(() => 1),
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
    _FPDFPageObj_SetMatrix: vi.fn(() => 1),
    _FPDFText_SetText: vi.fn((obj: number) => (obj === 200 ? 1 : setTextResult)),
    _FPDFPageObj_NewTextObj: vi.fn(() => 200),
    _FPDFPage_InsertObject: vi.fn(() => {
      objects++;
    }),
    _FPDFPage_RemoveObject: vi.fn(() => {
      objects--;
      return 1;
    }),
    _FPDFPageObj_Destroy: vi.fn(),
    _FPDFPage_GenerateContent: vi.fn(() => 1),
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

  it("checks the entire text before SetText can drop an unencodable suffix", () => {
    const { pdfium } = makeMockPdfium(1);
    pdfium._FPDFFont_GetGlyphWidth = (_font, code) => Number(code !== 0xe9);
    expect(replacePageTextObject(pdfium, 1, 0, 0, "café").replaced).toBe(false);
    expect(pdfium._FPDFText_SetText).not.toHaveBeenCalled();
    expect(pdfium._FPDFPage_GenerateContent).not.toHaveBeenCalled();
  });

  it("allows spaces without outlines and checks repeated characters once per font", () => {
    const { pdfium } = makeMockPdfium(1);
    pdfium._FPDFFont_GetGlyphPath = vi.fn((_font, code) => (code === 32 ? 0 : 88));
    expect(replacePageTextObject(pdfium, 1, 0, 0, "A  A").replaced).toBe(true);
    expect(pdfium._FPDFFont_GetGlyphWidth).toHaveBeenCalledTimes(2);
    expect(pdfium._FPDFFont_GetGlyphPath).toHaveBeenCalledTimes(1);
  });

  it.each(["no outline", "no color", "embedded NUL", "surrogate pair"])(
    "keeps the original and releases an unusable fallback (%s)",
    (failure) => {
      const { pdfium, freed } = makeMockPdfium(1);
      if (failure === "no outline") pdfium._FPDFFont_GetGlyphPath = () => 0;
      if (failure === "no color") pdfium._FPDFPageObj_GetFillColor = () => 0;
      const text =
        failure === "embedded NUL" ? "A\0B" : failure === "surrogate pair" ? "A😀B" : "AB";
      const result = replacePageTextObject(pdfium, 1, 0, 0, text, {
        fallbackFontName: "Symbol",
        forceFallbackFont: failure === "no color",
      });
      expect(result).toEqual({ replaced: false, usedFallbackFont: false, newObjectIndex: -1 });
      expect(pdfium._FPDFText_SetText).not.toHaveBeenCalled();
      expect(pdfium._FPDFPageObj_Destroy).toHaveBeenCalledExactlyOnceWith(200);
      expect(pdfium._FPDFPage_RemoveObject).not.toHaveBeenCalled();
      expect(pdfium._FPDFPage_InsertObject).not.toHaveBeenCalled();
      expect(pdfium._FPDFPage_GenerateContent).not.toHaveBeenCalled();
      expect(pdfium._malloc).toHaveBeenCalledTimes(freed.length);
    },
  );

  it("does not discard the old object on a failed insert", () => {
    const { pdfium } = makeMockPdfium(0);
    pdfium._FPDFPage_InsertObject = vi.fn();
    expect(replacePageTextObject(pdfium, 1, 0, 0, "City").replaced).toBe(false);
    expect(pdfium._FPDFPage_RemoveObject).not.toHaveBeenCalled();
    expect(pdfium._FPDFPageObj_Destroy).not.toHaveBeenCalled();
  });

  it("rolls back an inserted replacement if removing the original fails", () => {
    const { pdfium } = makeMockPdfium(0);
    pdfium._FPDFPage_RemoveObject = vi.fn((_page, obj) => Number(obj === 200));
    expect(replacePageTextObject(pdfium, 1, 0, 0, "City").replaced).toBe(false);
    expect(pdfium._FPDFPageObj_Destroy).toHaveBeenCalledExactlyOnceWith(200);
    expect(pdfium._FPDFPage_GenerateContent).not.toHaveBeenCalled();
  });
});
