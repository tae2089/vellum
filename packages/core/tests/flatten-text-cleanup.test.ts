import { afterEach, describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import type { PageInfo } from "../src/types.js";
import {
  createAnnotationPageObjects,
  type ExtendedAnnotPdfiumModule,
} from "../src/worker/pdfium-annot-objects.js";

const page: PageInfo = { pageIndex: 0, width: 400, height: 400, rotation: 0 };
const border = 10;
const first = 20;
const second = 21;
const third = 22;
const bitmap = 30;
const image = 31;
const mixed = "Alpha\n검토용\nBeta";

function flatten(pdfium: ExtendedAnnotPdfiumModule, text: string) {
  const annotation: Annotation = {
    id: "box",
    pageIndex: 0,
    rect: { x: 0.25, y: 0.25, width: 0.5, height: 0.25 },
    color: { r: 24, g: 56, b: 98, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "freeText", text, fontSize: 12 },
  };
  return createAnnotationPageObjects(pdfium, 1, 2, page, annotation);
}

function fixture() {
  const heap = new Uint8Array(512 * 1024);
  const memory = new DataView(heap.buffer);
  const lines: { object: number; matches: boolean }[] = [];
  let next = 16;
  let nextText = first;
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI
  const api = {
    HEAPU8: heap,
    _malloc(size: number) {
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      return ptr;
    },
    _free: vi.fn(),
    _FPDFPageObj_CreateNewPath: () => border,
    _FPDFPath_LineTo: () => 1,
    _FPDFPath_Close: () => 1,
    _FPDFPath_SetDrawMode: () => 1,
    _FPDFPageObj_NewTextObj: vi.fn(() => nextText++),
    _FPDFText_SetText: vi.fn((object: number, ptr: number) => {
      let end = ptr;
      while (memory.getUint16(end, true)) end += 2;
      const text = new TextDecoder("utf-16le").decode(heap.subarray(ptr, end));
      lines.push({ object, matches: text === ["Alpha", "Beta", "Gamma"][lines.length] });
      return 1;
    }),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPageObj_Transform: vi.fn((_obj: number, ..._matrix: number[]) => {}),
    _FPDFPageObj_Destroy: vi.fn((_object: number) => {}),
    _FPDFBitmap_CreateEx: () => bitmap,
    _FPDFBitmap_Destroy: vi.fn(),
    _FPDFPageObj_NewImageObj: () => image,
    _FPDFImageObj_SetBitmap: vi.fn(() => 1),
    _FPDFImageObj_SetMatrix: vi.fn((_obj: number, ..._matrix: number[]) => 1),
  } satisfies Partial<ExtendedAnnotPdfiumModule>;
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI
  const destroyed = () =>
    api._FPDFPageObj_Destroy.mock.calls.map(([obj]) => obj).sort((a, b) => a - b);
  return { api, pdfium: api as unknown as ExtendedAnnotPdfiumModule, lines, destroyed };
}

function mockCanvas() {
  const draws: { matches: boolean; x: number; y: number }[] = [];
  const ctx = {
    fillText(text: string, x: number, y: number) {
      draws.push({ matches: text === "검토용", x, y });
    },
    getImageData(_x: number, _y: number, width: number, height: number) {
      return { data: new Uint8ClampedArray(width * height * 4) };
    },
  };
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return ctx;
      }
    },
  );
  return draws;
}

afterEach(() => vi.unstubAllGlobals());

describe("flattened multiline free text (#1423)", () => {
  it.each(["create", "write", "fill"])(
    "releases completed lines when the third line fails at %s",
    (stage) => {
      const { api, pdfium, destroyed } = fixture();
      if (stage === "create") {
        api._FPDFPageObj_NewTextObj
          .mockReturnValueOnce(first)
          .mockReturnValueOnce(second)
          .mockReturnValueOnce(0);
      } else {
        const call = stage === "write" ? api._FPDFText_SetText : api._FPDFPageObj_SetFillColor;
        call.mockReturnValueOnce(1).mockReturnValueOnce(1).mockReturnValueOnce(0);
      }

      expect(() => flatten(pdfium, "Alpha\nBeta\nGamma\nDelta")).toThrow(
        expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
      );
      expect(api._FPDFPageObj_NewTextObj).toHaveBeenCalledTimes(3);
      expect(api._FPDFPageObj_Transform.mock.calls.map(([object]) => object)).toEqual([
        first,
        second,
      ]);
      // A failed write releases the current object locally. A failed fill leaves
      // it on the outer cleanup list. Both paths must release each handle once.
      expect(destroyed()).toEqual(
        stage === "create" ? [border, first, second] : [border, first, second, third],
      );
    },
  );

  it("keeps both ASCII lines searchable around a raster-only Korean row", () => {
    const { api, pdfium, lines, destroyed } = fixture();
    const draws = mockCanvas();
    expect(flatten(pdfium, mixed)).toEqual([border, first, second, image]);
    expect(lines).toEqual([
      { object: first, matches: true },
      { object: second, matches: true },
    ]);
    // The box spans (100, 200) to (300, 300). The Latin lines must remain two
    // line heights apart even though the middle row lives in a 2x bitmap.
    const placements = api._FPDFPageObj_Transform.mock.calls;
    expect(placements.map(([obj, ...m]) => [obj, m[4]])).toEqual([
      [first, 105],
      [second, 105],
    ]);
    const [top, bottom] = placements.map((m) => m[6]);
    expect(top).toBeCloseTo(300 - 3 - 12 * 0.93);
    expect(top - bottom).toBeCloseTo(30);
    expect(draws).toEqual([{ matches: true, x: 10, y: 60 }]);
    // Font-specific baselines differ slightly between Helvetica and Korean glyphs.
    expect(Math.abs((top + bottom) / 2 - (300 - draws[0].y / 2))).toBeLessThan(2);
    expect(api._FPDFImageObj_SetBitmap).toHaveBeenCalledExactlyOnceWith(0, 0, image, bitmap);
    expect(api._FPDFImageObj_SetMatrix).toHaveBeenLastCalledWith(
      image,
      200,
      0,
      expect.closeTo(0),
      100,
      100,
      200,
    );
    expect(api._FPDFBitmap_Destroy).toHaveBeenCalledExactlyOnceWith(bitmap);
    expect(destroyed()).toEqual([]);
  });

  it("also releases searchable lines and the pending image if bitmap attachment fails", () => {
    const { api, pdfium, destroyed } = fixture();
    mockCanvas();
    api._FPDFImageObj_SetBitmap.mockReturnValueOnce(0);
    expect(() => flatten(pdfium, mixed)).toThrow(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    expect(destroyed()).toEqual([border, first, second, image]);
    expect(api._FPDFBitmap_Destroy).toHaveBeenCalledExactlyOnceWith(bitmap);
  });
});
