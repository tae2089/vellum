import { describe, expect, it } from "vitest";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { isSimpleStructuralPath, redactPathObject } from "../src/worker/pdfium-redaction-path.js";
import { hasTransparentOrMaskImage } from "../src/worker/pdfium-redaction-smask.js";
import { readSafeCharBox } from "../src/worker/pdfium-redaction-text.js";
import {
  padDegenerateBox,
  pageObjectsUseType3Font,
  pageUsesType3Font,
} from "../src/worker/pdfium-redaction-type3.js";
import { expandDegenerateRect } from "../src/worker/pdfium-search-rects.js";

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI mock symbols
function makeMemPdfium() {
  const heap = new Uint8Array(65536);
  const view = new DataView(heap.buffer);
  let nextPtr = 64;
  return {
    heap,
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    HEAPF32: new Float32Array(heap.buffer),
    HEAPF64: new Float64Array(heap.buffer),
    view,
    _malloc(size: number) {
      const aligned = (size + 7) & ~7;
      const ptr = nextPtr;
      nextPtr += aligned;
      return ptr;
    },
    _free() {},
  };
}

describe("Batch A: redaction security & reliability (#699-#702)", () => {
  it("#699 expands zero-height unembedded CJK char boxes and search rects", () => {
    const mem = makeMemPdfium();
    const fakePdfium = {
      ...mem,
      _FPDFText_GetCharBox(_tp: number, _i: number, l: number, r: number, b: number, t: number) {
        mem.HEAPF64[l >> 3] = 100;
        mem.HEAPF64[r >> 3] = 112;
        mem.HEAPF64[b >> 3] = 700;
        mem.HEAPF64[t >> 3] = 700; // zero height!
        return 1;
      },
      _FPDFText_GetLooseCharBox(_tp: number, _i: number, rectPtr: number) {
        const f = rectPtr >> 2;
        mem.HEAPF32[f] = 100;
        mem.HEAPF32[f + 1] = 710;
        mem.HEAPF32[f + 2] = 112;
        mem.HEAPF32[f + 3] = 698;
        return 1;
      },
      _FPDFText_GetFontSize: () => 12,
    } as never;

    const ptr = mem._malloc(48);
    const box = readSafeCharBox(fakePdfium, 1, 0, ptr);
    expect(box).not.toBeNull();
    expect((box?.top ?? 0) - (box?.bottom ?? 0)).toBeGreaterThanOrEqual(10);

    const expanded = expandDegenerateRect(fakePdfium, 1, 0, 3, 100, 700, 136, 700, ptr);
    expect(expanded.top - expanded.bottom).toBeGreaterThanOrEqual(10);

    const padded = padDegenerateBox({ left: 100, bottom: 700, right: 136, top: 700 });
    expect(padded.top - padded.bottom).toBe(12);
  });

  it("#700 refuses to skip multi-glyph / Bezier paths and removes only intersecting subpaths", () => {
    const mem = makeMemPdfium();
    const segments = [
      { type: 2, x: 10, y: 10, close: 0 },
      { type: 0, x: 20, y: 10, close: 0 },
      { type: 0, x: 20, y: 20, close: 1 },
      { type: 2, x: 80, y: 10, close: 0 },
      { type: 0, x: 90, y: 10, close: 0 },
      { type: 0, x: 90, y: 20, close: 1 },
      { type: 2, x: 150, y: 10, close: 0 },
      { type: 1, x: 155, y: 25, close: 0 },
    ];
    let removed = 0;
    let inserted = 0;
    let builtMoves = 0;
    const fakePdfium = {
      ...mem,
      _FPDFPath_CountSegments: () => segments.length,
      _FPDFPath_GetPathSegment: (_obj: number, idx: number) => idx + 1,
      _FPDFPathSegment_GetType: (seg: number) => segments[seg - 1]?.type ?? -1,
      _FPDFPathSegment_GetPoint: (seg: number, xPtr: number, yPtr: number) => {
        const s = segments[seg - 1];
        if (!s) return 0;
        mem.HEAPF32[xPtr >> 2] = s.x;
        mem.HEAPF32[yPtr >> 2] = s.y;
        return 1;
      },
      _FPDFPathSegment_GetClose: (seg: number) => segments[seg - 1]?.close ?? 0,
      _FPDFPageObj_GetMatrix: () => 0,
      _FPDFPageObj_CreateNewPath: () => 99,
      _FPDFPath_MoveTo: () => {
        builtMoves += 1;
        return 1;
      },
      _FPDFPath_LineTo: () => 1,
      _FPDFPath_BezierTo: () => 1,
      _FPDFPath_Close: () => 1,
      _FPDFPath_GetDrawMode: () => 0,
      _FPDFPageObj_GetFillColor: () => 0,
      _FPDFPageObj_GetStrokeColor: () => 0,
      _FPDFPageObj_GetStrokeWidth: () => 0,
      _FPDFPage_RemoveObject: () => {
        removed += 1;
        return 1;
      },
      _FPDFPageObj_Destroy: () => {},
      _FPDFPage_InsertObject: () => {
        inserted += 1;
      },
    } as never;

    const objBox = { left: 10, bottom: 10, right: 160, top: 25 };
    const mask = [{ left: 75, bottom: 0, right: 100, top: 30 }];
    expect(isSimpleStructuralPath(fakePdfium, 1, objBox, mask)).toBe(false);

    // Subpath 2 hits mask; subpath 3 has malformed single bezier control -> safe fallback-remove
    const outcome = redactPathObject(fakePdfium, 1, 1, mask);
    expect(outcome).toBe("fallback-remove");
    expect(builtMoves).toBe(2);
    expect(removed).toBe(0);
    expect(inserted).toBe(0);

    // Clean two-subpath vector keeps surviving glyph only
    segments.splice(6, 2);
    const outcome2 = redactPathObject(fakePdfium, 1, 1, mask);
    expect(outcome2).toBe("redacted");
    expect(removed).toBe(1);
    expect(inserted).toBe(1);
  });

  it("#701 detects inherited /Resources Type 3 fonts and live PDFium Type 3 text objects", () => {
    const inheritedPdf = encodeRawLatin1(
      "%PDF-1.4\n" +
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n" +
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 4 0 R >> >> >> endobj\n" +
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\n" +
        "4 0 obj << /Type /Font /Subtype /Type3 >> endobj\n",
    );
    expect(pageUsesType3Font(inheritedPdf, 0)).toBe(true);

    const mem = makeMemPdfium();
    const fakePdfium = {
      ...mem,
      _FPDFPage_CountObjects: () => 1,
      _FPDFPage_GetObject: () => 11,
      _FPDFPageObj_GetType: () => 1,
      _FPDFTextObj_GetFont: () => 22,
      _FPDFFont_GetBaseFontName: (_f: number, p: number) => {
        mem.HEAPU8[p] = 0;
        return 1;
      },
      _FPDFFont_GetFamilyName: (_f: number, p: number) => {
        mem.HEAPU8[p] = 0;
        return 1;
      },
    } as never;
    expect(pageObjectsUseType3Font(fakePdfium, 1)).toBe(true);
  });

  it("#702 does not treat opaque 1-bit DeviceGray scans as transparent masks", () => {
    const mem = makeMemPdfium();
    const fakeOpaque1Bit = {
      ...mem,
      _FPDFPageObj_HasTransparency: () => 0,
      _FPDFImageObj_GetImageMetadata: (_obj: number, _page: number, metaPtr: number) => {
        mem.HEAP32[(metaPtr + 16) >> 2] = 1; // 1 bpp
        mem.HEAP32[(metaPtr + 20) >> 2] = 1; // DeviceGray (NOT stencil ImageMask=0)
        return 1;
      },
    } as never;
    expect(hasTransparentOrMaskImage(fakeOpaque1Bit, 1, 1, 1, 1, 1240, 1754, 1240, 64)).toBe(false);

    const fakeStencilMask = {
      ...mem,
      _FPDFPageObj_HasTransparency: () => 0,
      _FPDFImageObj_GetImageMetadata: (_obj: number, _page: number, metaPtr: number) => {
        mem.HEAP32[(metaPtr + 16) >> 2] = 1;
        mem.HEAP32[(metaPtr + 20) >> 2] = 0; // Stencil ImageMask!
        return 1;
      },
    } as never;
    expect(hasTransparentOrMaskImage(fakeStencilMask, 1, 1, 1, 1, 100, 100, 100, 64)).toBe(true);
  });
});
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI mock symbols
