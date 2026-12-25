import { describe, expect, it, vi } from "vitest";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { redactImageObjectWithMatrix } from "../src/worker/pdfium-redaction-image.js";
import {
  getType3PlacementMatrix,
  type PartialRedactPdfiumModule,
  pageUsesType3Font,
  redactTextObjectPartially,
} from "../src/worker/pdfium-redaction-partial.js";
import { redactType3PageViaRaster } from "../src/worker/pdfium-redaction-type3.js";

function createTestHeap(size = 64 * 1024) {
  const buffer = new ArrayBuffer(size);
  const heapU8 = new Uint8Array(buffer);
  const heapU32 = new Uint32Array(buffer);
  const heap32 = new Int32Array(buffer);
  const heapF32 = new Float32Array(buffer);
  const heapF64 = new Float64Array(buffer);
  let nextPtr = 256;
  const malloc = (n: number) => {
    const aligned = (nextPtr + 7) & ~7;
    nextPtr = aligned + Math.max(8, n);
    return aligned;
  };
  return { heapU8, heapU32, heap32, heapF32, heapF64, malloc, free: () => {} };
}

function makeImageMock(
  w: number,
  h: number,
  matrix: [number, number, number, number, number, number],
  paintPixel: (x: number, y: number) => [number, number, number, number],
  extras: Partial<PartialRedactPdfiumModule> = {},
) {
  const mem = createTestHeap(128 * 1024);
  const stride = w * 4;
  const imgPtr = mem.malloc(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = paintPixel(x, y);
      const off = imgPtr + y * stride + x * 4;
      mem.heapU8[off] = b;
      mem.heapU8[off + 1] = g;
      mem.heapU8[off + 2] = r;
      mem.heapU8[off + 3] = a;
    }
  }
  let currentBuf = imgPtr;
  // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
  const pdfium = {
    HEAPU8: mem.heapU8,
    HEAPU32: mem.heapU32,
    HEAP32: mem.heap32,
    HEAPF32: mem.heapF32,
    HEAPF64: mem.heapF64,
    _malloc: mem.malloc,
    _free: mem.free,
    _FPDFPageObj_GetMatrix: (_obj: number, ptr: number) => {
      const b = ptr >> 2;
      for (let i = 0; i < 6; i++) mem.heapF32[b + i] = matrix[i] ?? 0;
      return 1;
    },
    _FPDFImageObj_GetBitmap: () => 1,
    _FPDFImageObj_SetBitmap: (_p: number, _c: number, _o: number, bmp: number) => {
      currentBuf = bmp;
      return 1;
    },
    _FPDFBitmap_GetWidth: () => w,
    _FPDFBitmap_GetHeight: () => h,
    _FPDFBitmap_GetStride: () => stride,
    _FPDFBitmap_GetBuffer: () => currentBuf,
    _FPDFBitmap_GetFormat: () => 4,
    _FPDFBitmap_CreateEx: (_w: number, _h: number, _fmt: number, ptr: number) => ptr,
    _FPDFBitmap_Destroy: () => {},
    ...extras,
  } as unknown as PartialRedactPdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

  const countRed = () => {
    let red = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = currentBuf + y * stride + x * 4;
        if ((mem.heapU8[off + 2] ?? 0) > 200 && (mem.heapU8[off] ?? 0) < 50) red += 1;
      }
    }
    return red;
  };
  return { pdfium, mem, countRed, getBuf: () => currentBuf };
}

describe("Batch 26 — Redaction security & fidelity (#640, #641, #643, #644, #652, #657)", () => {
  it("#640 redacts exact corner pixels across upright, flipped, 90°, 180°, and 270° image matrices", () => {
    // 10×10 image: red square in bitmap top-left (x<5, y<5), green elsewhere
    const paint = (x: number, y: number): [number, number, number, number] =>
      x < 5 && y < 5 ? [255, 0, 0, 255] : [0, 255, 0, 255];

    const cases: Array<{
      name: string;
      matrix: [number, number, number, number, number, number];
      redBox: { left: number; bottom: number; right: number; top: number };
    }> = [
      {
        name: "upright",
        matrix: [100, 0, 0, 100, 0, 0],
        redBox: { left: 0, bottom: 50, right: 50, top: 100 },
      },
      {
        name: "flipY",
        matrix: [100, 0, 0, -100, 0, 100],
        redBox: { left: 0, bottom: 0, right: 50, top: 50 },
      },
      {
        name: "rot90",
        matrix: [0, 100, -100, 0, 100, 0],
        redBox: { left: 0, bottom: 0, right: 50, top: 50 },
      },
      {
        name: "rot180",
        matrix: [-100, 0, 0, -100, 100, 100],
        redBox: { left: 50, bottom: 0, right: 100, top: 50 },
      },
      {
        name: "rot270",
        matrix: [0, -100, 100, 0, 0, 100],
        redBox: { left: 50, bottom: 50, right: 100, top: 100 },
      },
    ];

    for (const c of cases) {
      const { pdfium, countRed } = makeImageMock(10, 10, c.matrix, paint);
      expect(countRed(), c.name).toBe(25);
      const outcome = redactImageObjectWithMatrix(
        pdfium,
        1,
        { left: 0, bottom: 0, right: 100, top: 100 },
        [c.redBox],
      );
      expect(outcome, c.name).toBe("redacted");
      expect(countRed(), c.name).toBe(0);
    }
  });

  it("#640 fails closed when image matrix is unavailable or singular", () => {
    const { pdfium } = makeImageMock(4, 4, [0, 0, 0, 0, 0, 0], () => [255, 0, 0, 255]);
    expect(
      redactImageObjectWithMatrix(pdfium, 1, { left: 0, bottom: 0, right: 100, top: 100 }, [
        { left: 0, bottom: 0, right: 50, top: 50 },
      ]),
    ).toBe("fallback-remove");
  });

  it("#657 detects transparent SMask / ImageMask and falls back safely when compositor unavailable", () => {
    const { pdfium } = makeImageMock(4, 4, [40, 0, 0, 40, 0, 0], (x) =>
      x < 2 ? [0, 255, 0, 255] : [0, 255, 0, 0],
    );
    const outcome = redactImageObjectWithMatrix(
      pdfium,
      1,
      { left: 0, bottom: 0, right: 40, top: 40 },
      [{ left: 0, bottom: 0, right: 20, top: 40 }],
    );
    expect(outcome).toBe("fallback-remove");
  });

  it("#641 detects Type 3 fonts per page and computes exact rotation+origin placement matrix", () => {
    const pdf = encodeRawLatin1(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
        "4 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F2 6 0 R >> >> >> endobj",
        "5 0 obj << /Type /Font /Subtype /Type3 >> endobj",
        "6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
        "trailer << /Root 1 0 R >>",
      ].join("\n"),
    );
    expect(pageUsesType3Font(pdf, 0)).toBe(true);
    expect(pageUsesType3Font(pdf, 1)).toBe(false);

    const crop: [number, number, number, number] = [50, 100, 650, 900]; // cw=600, ch=800
    expect(getType3PlacementMatrix(crop, 0)).toEqual([600, 0, 0, 800, 50, 100]);
    expect(getType3PlacementMatrix(crop, 1)).toEqual([0, 800, -600, 0, 650, 100]);
    expect(getType3PlacementMatrix(crop, 2)).toEqual([-600, 0, 0, -800, 650, 900]);
    expect(getType3PlacementMatrix(crop, 3)).toEqual([0, -800, 600, 0, 50, 900]);

    const mem = createTestHeap(1024 * 1024);
    const setMatrix = vi.fn();
    const fillRect = vi.fn();
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const pdfium = {
      HEAPU8: mem.heapU8,
      HEAP32: mem.heap32,
      HEAPF32: mem.heapF32,
      _malloc: mem.malloc,
      _free: mem.free,
      _FPDFPage_GetCropBox: (_p: number, l: number, b: number, r: number, t: number) => {
        mem.heapF32[l >> 2] = 50;
        mem.heapF32[b >> 2] = 100;
        mem.heapF32[r >> 2] = 250;
        mem.heapF32[t >> 2] = 300;
        return 1;
      },
      _FPDFPage_GetRotation: () => 1,
      _FPDFBitmap_CreateEx: (_w: number, _h: number, _f: number, p: number) => p,
      _FPDFBitmap_Destroy: () => {},
      _FPDFBitmap_FillRect: (
        bmp: number,
        x: number,
        y: number,
        w: number,
        h: number,
        color: number,
      ) => {
        fillRect(x, y, w, h, color);
        if (color === 0xff000000) {
          for (let py = y; py < y + h; py++) {
            for (let px = x; px < x + w; px++) {
              const off = bmp + py * 400 * 4 + px * 4;
              mem.heapU8[off] = 0;
              mem.heapU8[off + 1] = 0;
              mem.heapU8[off + 2] = 0;
              mem.heapU8[off + 3] = 255;
            }
          }
        }
      },
      _FPDF_RenderPageBitmap: () => {},
      _FPDFPage_CountObjects: () => 1,
      _FPDFPage_GetObject: () => 7,
      _FPDFPage_RemoveObject: () => 1,
      _FPDFPageObj_Destroy: () => {},
      _FPDFPageObj_NewImageObj: () => 9,
      _FPDFImageObj_SetBitmap: () => 1,
      _FPDFImageObj_SetMatrix: setMatrix,
      _FPDFPage_InsertObject: () => {},
    } as unknown as PartialRedactPdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    redactType3PageViaRaster(
      pdfium,
      1,
      1,
      { pageIndex: 0, width: 200, height: 200, rotation: 90 },
      [{ left: 50, bottom: 100, right: 150, top: 200 }],
    );
    expect(setMatrix).toHaveBeenCalledWith(9, 0, 200, -200, 0, 250, 100);
  });

  it("#652 returns untouched when redaction box only overlaps whitespace/neighbor margin", () => {
    const mem = createTestHeap(64 * 1024);
    const text = "LEFT   RIGHT";
    const setText = vi.fn(() => 1);
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const pdfium = {
      HEAPU8: mem.heapU8,
      HEAPF64: mem.heapF64,
      _malloc: mem.malloc,
      _free: mem.free,
      _FPDFTextObj_GetText: (_o: number, _tp: number, buf: number, len: number) => {
        if (!len) return (text.length + 1) * 2;
        for (let i = 0; i < text.length; i++) {
          mem.heapU8[buf + i * 2] = text.charCodeAt(i);
          mem.heapU8[buf + i * 2 + 1] = 0;
        }
        mem.heapU8[buf + text.length * 2] = 0;
        mem.heapU8[buf + text.length * 2 + 1] = 0;
        return (text.length + 1) * 2;
      },
      _FPDFText_SetText: setText,
      _FPDFText_CountChars: () => text.length,
      _FPDFText_GetUnicode: (_tp: number, i: number) => text.charCodeAt(i),
      _FPDFText_GetCharBox: (
        _tp: number,
        i: number,
        l: number,
        r: number,
        b: number,
        t: number,
      ) => {
        const x = 10 + i * 10;
        mem.heapF64[l >> 3] = x;
        mem.heapF64[r >> 3] = x + 8;
        mem.heapF64[b >> 3] = 100;
        mem.heapF64[t >> 3] = 112;
        return 1;
      },
    } as unknown as PartialRedactPdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    // Cover only the middle whitespace gap (chars 4..6 are spaces at x=50..78)
    const outcome = redactTextObjectPartially(
      pdfium,
      1,
      1,
      { left: 10, bottom: 100, right: 130, top: 112 },
      [{ left: 52, bottom: 100, right: 76, top: 112 }],
    );
    expect(outcome).toBe("untouched");
    expect(setText).not.toHaveBeenCalled();
  });

  it("#643/#644 preserves original font, fill color, matrix scale/rotation, and char origin on split", () => {
    const mem = createTestHeap(64 * 1024);
    const text = "ABCDE";
    const createTextObj = vi.fn(() => 99);
    const setFillColor = vi.fn();
    const setMatrix = vi.fn((_obj: number, ptr: number) => {
      const b = ptr >> 2;
      lastMat = [
        mem.heapF32[b] ?? 0,
        mem.heapF32[b + 1] ?? 0,
        mem.heapF32[b + 2] ?? 0,
        mem.heapF32[b + 3] ?? 0,
        mem.heapF32[b + 4] ?? 0,
        mem.heapF32[b + 5] ?? 0,
      ];
    });
    let lastMat: number[] = [];
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const pdfium = {
      HEAPU8: mem.heapU8,
      HEAP32: mem.heap32,
      HEAPF32: mem.heapF32,
      HEAPF64: mem.heapF64,
      _malloc: mem.malloc,
      _free: mem.free,
      _FPDFTextObj_GetText: (_o: number, _tp: number, buf: number, len: number) => {
        if (!len) return (text.length + 1) * 2;
        for (let i = 0; i < text.length; i++) {
          mem.heapU8[buf + i * 2] = text.charCodeAt(i);
          mem.heapU8[buf + i * 2 + 1] = 0;
        }
        mem.heapU8[buf + text.length * 2] = 0;
        mem.heapU8[buf + text.length * 2 + 1] = 0;
        return (text.length + 1) * 2;
      },
      _FPDFText_SetText: () => 1,
      _FPDFText_CountChars: () => text.length,
      _FPDFText_GetUnicode: (_tp: number, i: number) => text.charCodeAt(i),
      _FPDFText_GetCharBox: (
        _tp: number,
        i: number,
        l: number,
        r: number,
        b: number,
        t: number,
      ) => {
        mem.heapF64[l >> 3] = 10 + i * 20;
        mem.heapF64[r >> 3] = 28 + i * 20;
        mem.heapF64[b >> 3] = 100;
        mem.heapF64[t >> 3] = 124;
        return 1;
      },
      _FPDFText_GetCharOrigin: (_tp: number, i: number, ox: number, oy: number) => {
        mem.heapF64[ox >> 3] = 10 + i * 20;
        mem.heapF64[oy >> 3] = 104;
        return 1;
      },
      _FPDFTextObj_GetFont: () => 777,
      _FPDFTextObj_GetFontSize: (_o: number, ptr: number) => {
        mem.heapF32[ptr >> 2] = 1; // font size 1 with 24× CTM!
        return 1;
      },
      _FPDFPageObj_GetMatrix: (_o: number, ptr: number) => {
        const b = ptr >> 2;
        mem.heapF32[b] = 0;
        mem.heapF32[b + 1] = 24;
        mem.heapF32[b + 2] = -24;
        mem.heapF32[b + 3] = 0;
        mem.heapF32[b + 4] = 10;
        mem.heapF32[b + 5] = 100;
        return 1;
      },
      _FPDFPageObj_GetFillColor: (_o: number, r: number, g: number, b: number, a: number) => {
        mem.heapU32[r >> 2] = 220;
        mem.heapU32[g >> 2] = 20;
        mem.heapU32[b >> 2] = 30;
        mem.heapU32[a >> 2] = 255;
        return 1;
      },
      _FPDFPageObj_CreateTextObj: createTextObj,
      _FPDFPageObj_SetFillColor: setFillColor,
      _FPDFPageObj_SetMatrix: setMatrix,
      _FPDFPage_RemoveObject: () => 1,
      _FPDFPageObj_Destroy: () => {},
      _FPDFPage_InsertObject: () => {},
    } as unknown as PartialRedactPdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    // Mask middle char 'C' (index 2, x=50..68)
    const outcome = redactTextObjectPartially(
      pdfium,
      1,
      1,
      { left: 10, bottom: 100, right: 110, top: 124 },
      [{ left: 50, bottom: 100, right: 68, top: 124 }],
      1,
      1,
    );
    expect(outcome).toBe("redacted");
    expect(createTextObj).toHaveBeenCalledWith(1, 777, 1);
    expect(setFillColor).toHaveBeenCalledWith(99, 220, 20, 30, 255);
    expect(lastMat.slice(0, 4)).toEqual([0, 24, -24, 0]);
    expect(lastMat[4]).toBe(70); // 'D' originX
    expect(lastMat[5]).toBe(104); // 'D' originY
  });
});
