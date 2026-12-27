import { afterEach, describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import type { PageInfo } from "../src/types.js";
import {
  createAnnotationPageObjects,
  type ExtendedAnnotPdfiumModule,
} from "../src/worker/pdfium-annot-objects.js";

const rotations = [0, 90, 180, 270] as const;
const textObject = 11;
const imageObject = 12;
const cropX = 53;
const cropY = 67;
const ascii = "WIDE iii";
const korean = "검토용";

function watermark(text: string, rotationDeg: number): Annotation {
  return {
    id: "mark",
    pageIndex: 0,
    // Older documents can store a nominal rectangle away from the page center.
    rect: { x: 0.08, y: 0.04, width: 0.3, height: 0.1 },
    color: { r: 100, g: 116, b: 139, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "watermark", text, opacity: 0.25, rotationDeg },
  };
}

function fixture(rotation: PageInfo["rotation"], width = 400, height = 630) {
  const [w, h] = rotation % 180 === 0 ? [width, height] : [height, width];
  const page = { pageIndex: 0, width: w, height: h, rotation };
  const heap = new Uint8Array(256 * 1024);
  const doubles = new Float64Array(heap.buffer);
  const floats = new Float32Array(heap.buffer);
  const label = { font: "", size: 0, matches: false };
  let next = 16;
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI
  const api = {
    HEAPU8: heap,
    HEAPF64: doubles,
    HEAPF32: floats,
    _malloc(size: number) {
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      return ptr;
    },
    _free: vi.fn(),
    _FPDFPageObj_NewTextObj(_doc: number, ptr: number, size: number) {
      label.font = new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr)));
      label.size = size;
      return textObject;
    },
    _FPDFText_SetText: vi.fn((_obj: number, ptr: number) => {
      const view = new DataView(heap.buffer);
      let end = ptr;
      while (view.getUint16(end, true)) end += 2;
      label.matches = new TextDecoder("utf-16le").decode(heap.subarray(ptr, end)) === ascii;
      return 1;
    }),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPageObj_GetBounds: vi.fn((_obj: number, ptr: number) => {
      // Deliberately asymmetric ink, centered at (80, 11) from the text origin.
      floats.set([-4, -6, 164, 28], ptr >> 2);
      return 1;
    }),
    _FPDFPageObj_Transform: vi.fn((_obj: number, ..._matrix: number[]) => {}),
    _FPDFPageObj_NewImageObj: vi.fn(() => imageObject),
    _FPDFImageObj_SetBitmap: vi.fn(() => 1),
    _FPDFImageObj_SetMatrix: vi.fn((_obj: number, ..._matrix: number[]) => 1),
    _FPDFBitmap_CreateEx: vi.fn(() => 13),
    _FPDFBitmap_Destroy: vi.fn(),
    _FPDFPageObj_Destroy: vi.fn(),
  } satisfies Partial<ExtendedAnnotPdfiumModule>;
  const pdfium = api as unknown as ExtendedAnnotPdfiumModule;
  Object.assign(pdfium, {
    _FPDF_DeviceToPage(
      _page: number,
      _sx: number,
      _sy: number,
      deviceWidth: number,
      deviceHeight: number,
      _angle: number,
      dx: number,
      dy: number,
      outX: number,
      outY: number,
    ) {
      const x = (dx * w) / deviceWidth;
      const y = (dy * h) / deviceHeight;
      const points = {
        0: [x, height - y],
        90: [y, x],
        180: [width - x, y],
        270: [width - y, height - x],
      };
      const [u, v] = points[rotation];
      doubles[outX >> 3] = cropX + u;
      doubles[outY >> 3] = cropY + v;
      return 1;
    },
  });
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI
  const render = (annotation: Annotation, target: "annotation" | "page" = "page") =>
    createAnnotationPageObjects(pdfium, 1, 2, page, annotation, undefined, target);
  return { api, label, render };
}

function checkPlacement([a, b, c, d, e, f]: number[], x: number, y: number, angle: number) {
  const radians = (angle * Math.PI) / 180;
  const w = Math.hypot(a, b);
  const h = Math.hypot(c, d);
  expect(a / w).toBeCloseTo(Math.cos(radians));
  expect(b / w).toBeCloseTo(Math.sin(radians));
  expect(c / h).toBeCloseTo(-Math.sin(radians));
  expect(d / h).toBeCloseTo(Math.cos(radians));
  expect(x * a + y * c + e).toBeCloseTo(cropX + 200);
  expect(x * b + y * d + f).toBeCloseTo(cropY + 315);
  return { w, h };
}

function rasterFixture() {
  const ctx = {
    font: "",
    fillStyle: "",
    measureText: () => ({
      actualBoundingBoxLeft: -2,
      actualBoundingBoxRight: 184,
      actualBoundingBoxAscent: 50,
      actualBoundingBoxDescent: 6,
    }),
    setTransform: vi.fn(),
    fillText: vi.fn((value: string, x: number, y: number) => ({
      matches: value === korean,
      x,
      y,
    })),
    getImageData(_x: number, _y: number, width: number, height: number) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
  };
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return ctx;
      }
    },
  );
  return ctx;
}

afterEach(() => vi.unstubAllGlobals());

describe("watermarks flattened onto cropped, rotated pages (#1423)", () => {
  it.each(rotations)("centers searchable ASCII ink for /Rotate %i", (rotation) => {
    const { api, label, render } = fixture(rotation);
    expect(render(watermark(ascii, -35))).toEqual([textObject]);
    expect(label).toEqual({ font: "Helvetica-Bold", size: 32, matches: true });
    expect(api._FPDFPageObj_GetBounds).toHaveBeenCalledTimes(1);
    expect(api._FPDFPageObj_SetFillColor).toHaveBeenCalledWith(textObject, 100, 116, 139, 64);
    expect(api._FPDFPageObj_NewImageObj).not.toHaveBeenCalled();
    const [, ...matrix] = api._FPDFPageObj_Transform.mock.calls[0];
    const { w, h } = checkPlacement(matrix, 80, 11, rotation + 35);
    expect(w).toBeCloseTo(1);
    expect(h).toBeCloseTo(1);
  });

  it.each(rotations)(
    "centers Korean ink without a second text object for /Rotate %i",
    (rotation) => {
      const ctx = rasterFixture();
      const { api, render } = fixture(rotation);
      expect(render(watermark(korean, 25))).toEqual([imageObject]);
      expect(api._FPDFText_SetText).not.toHaveBeenCalled();
      expect(ctx.font).toContain("64px");
      expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 95, 32);
      expect(ctx.fillText.mock.results[0].value).toEqual({ matches: true, x: -93, y: 22 });
      expect(api._FPDFBitmap_Destroy).toHaveBeenCalledExactlyOnceWith(13);
      const matrix = api._FPDFImageObj_SetMatrix.mock.calls.at(-1)?.slice(1) ?? [];
      const { w, h } = checkPlacement(matrix, 0.5, 0.5, rotation - 25);
      expect(w).toBeCloseTo(95);
      expect(h).toBeCloseTo(32);
    },
  );

  it.each([
    [200, 24],
    [595, 47.6],
    [1200, 72],
  ])("uses the short edge of a %ipt page for the bounded point size", (width, expected) => {
    const { label, render } = fixture(90, width, width * 2);
    render(watermark(ascii, 0));
    expect(label.size).toBeCloseTo(expected);
  });

  it("preserves editable appearances and skips replies and blank watermarks", () => {
    const { api, render } = fixture(90);
    const mark = watermark(ascii, -35);
    expect(render({ ...mark, inReplyTo: "parent" })).toEqual([]);
    expect(render(watermark("   ", 0))).toEqual([]);
    expect(render(mark, "annotation")).toEqual([textObject]);
    expect(api._FPDFText_SetText).toHaveBeenCalledTimes(1);
    expect(api._FPDFPageObj_GetBounds).not.toHaveBeenCalled();
  });

  it("releases uncommitted objects on bounds or image placement failure", () => {
    const { api, render } = fixture(0);
    api._FPDFPageObj_GetBounds.mockReturnValueOnce(0);
    expect(() => render(watermark(ascii, 0))).toThrow(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    rasterFixture();
    api._FPDFImageObj_SetMatrix.mockReturnValue(0);
    expect(() => render(watermark(korean, 0))).toThrow(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    expect(api._FPDFPageObj_Destroy.mock.calls).toEqual([[textObject], [imageObject]]);
  });

  it("reports a missing rasterizer without exposing the watermark", () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    const { render } = fixture(0);
    expect(() => render(watermark(korean, -35))).toThrow(
      expect.objectContaining({
        code: "PAGE_OPERATION_FAILED",
        message: "Failed to flatten the PDF watermark.",
      }),
    );
  });
});
