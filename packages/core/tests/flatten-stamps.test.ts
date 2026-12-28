import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import type { PageInfo } from "../src/types.js";
import {
  createAnnotationPageObjects,
  type ExtendedAnnotPdfiumModule,
} from "../src/worker/pdfium-annot-objects.js";

const page: PageInfo = { pageIndex: 0, width: 600, height: 800, rotation: 0 };
const border = 11;
const text = 12;
const image = 13;
const bitmap = 14;
type Point = { x: number; y: number };

function stamp(label: string, imageDataUrl?: string): Annotation {
  return {
    id: "stamp",
    pageIndex: 0,
    // At the standard preset size this is a 120 x 48 pt box centered at
    // (210, 624) in PDF user space, deliberately away from the page center.
    rect: { x: 0.25, y: 0.19, width: 0.2, height: 0.06 },
    author: null,
    createdAt: null,
    color:
      label === "APPROVED" ? { r: 22, g: 163, b: 74, a: 255 } : { r: 100, g: 116, b: 139, a: 255 },
    kind: { type: "stamp", label, imageDataUrl },
  };
}

function corners(x: number, y: number, width: number, height: number) {
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
}

function fixture(inkWidth: number) {
  const heap = new Uint8Array(2048);
  const floats = new Float32Array(heap.buffer);
  let next = 16;
  const created: number[] = [];
  const outline: Point[] = [];
  // The measured ink starts to the right of and below the text origin.
  const ink = corners(2, -2, inkWidth, 12);
  const label = { font: "", size: 0, value: "" };
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI symbols
  const api = {
    HEAPU8: heap,
    HEAPF32: floats,
    HEAPF64: new Float64Array(heap.buffer),
    _malloc(size: number) {
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      return ptr;
    },
    _free: vi.fn(),
    _FPDFPageObj_CreateNewPath(x: number, y: number) {
      created.push(border);
      outline.push({ x, y });
      return border;
    },
    _FPDFPageObj_CreateNewRect(x: number, y: number, w: number, h: number) {
      created.push(border);
      outline.push(...corners(x, y, w, h));
      return border;
    },
    _FPDFPath_LineTo(_obj: number, x: number, y: number) {
      outline.push({ x, y });
      return 1;
    },
    _FPDFPath_Close: () => 1,
    _FPDFPath_SetDrawMode: vi.fn(() => 1),
    _FPDFPageObj_SetStrokeColor: vi.fn(() => 1),
    _FPDFPageObj_SetStrokeWidth: vi.fn(() => 1),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPageObj_NewTextObj(_doc: number, ptr: number, size: number) {
      created.push(text);
      label.font = new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr)));
      label.size = size;
      return text;
    },
    _FPDFText_SetText: vi.fn((_obj: number, ptr: number) => {
      const view = new DataView(heap.buffer);
      let end = ptr;
      while (view.getUint16(end, true)) end += 2;
      label.value = new TextDecoder("utf-16le").decode(heap.subarray(ptr, end));
      return 1;
    }),
    _FPDFPageObj_GetBounds: vi.fn((obj: number, ...pointers: number[]) => {
      if (obj !== text || !label.value) return 0;
      const bounds = [ink[0].x, ink[0].y, ink[2].x, ink[2].y];
      for (const [i, ptr] of pointers.entries()) floats[ptr >> 2] = bounds[i];
      return 1;
    }),
    _FPDFPageObj_Transform(obj, a, b, c, d, e, f) {
      for (const point of obj === text ? ink : outline) {
        const { x, y } = point;
        point.x = a * x + c * y + e;
        point.y = b * x + d * y + f;
      }
    },
    _FPDFPageObj_NewImageObj: vi.fn(() => image),
    _FPDFBitmap_CreateEx: () => bitmap,
    _FPDFBitmap_Destroy: vi.fn(),
    _FPDFImageObj_SetBitmap: vi.fn(() => 1),
    _FPDFImageObj_SetMatrix: vi.fn(() => 1),
    _FPDFPageObj_Destroy: vi.fn((_handle: number) => {}),
  } satisfies Partial<ExtendedAnnotPdfiumModule>;
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI symbols
  return { api, pdfium: api as unknown as ExtendedAnnotPdfiumModule, outline, ink, label, created };
}

function expectStampGeometry(
  points: Point[],
  width: number,
  height: number,
  frame = { x: 210, y: 624, angle: 6 },
) {
  expect(points).toHaveLength(4);
  const [bottomLeft, bottomRight, topRight] = points;
  const dx = bottomRight.x - bottomLeft.x;
  const dy = bottomRight.y - bottomLeft.y;
  expect((bottomLeft.x + topRight.x) / 2).toBeCloseTo(frame.x, 3);
  expect((bottomLeft.y + topRight.y) / 2).toBeCloseTo(frame.y, 3);
  // A counterclockwise angle of 6 degrees in PDF corresponds to CSS rotate(-6deg).
  expect((Math.atan2(dy, dx) * 180) / Math.PI).toBeCloseTo(frame.angle, 3);
  expect(Math.hypot(dx, dy)).toBeCloseTo(width, 3);
  expect(Math.hypot(topRight.x - bottomRight.x, topRight.y - bottomRight.y)).toBeCloseTo(height, 3);
}

describe("flattened preset stamps (#1527)", () => {
  it.each([
    { preset: "APPROVED", inkWidth: 74 },
    { preset: "DRAFT", inkWidth: 42 },
  ])("keeps the $preset label and outline centered and tilted together", ({ preset, inkWidth }) => {
    const { api, pdfium, outline, ink, label } = fixture(inkWidth);
    const annotation = stamp(preset);
    const objects = createAnnotationPageObjects(pdfium, 1, 2, page, annotation);
    expect(objects).toEqual([border, text]);
    expect(api._FPDFPageObj_NewImageObj).not.toHaveBeenCalled();
    expect(label.value).toBe(preset);
    expect(label.font).toBe("Helvetica-Bold");
    expect(label.size).toBeCloseTo(13, 0);
    expect(api._FPDFPageObj_GetBounds).toHaveBeenCalled();
    const { r, g, b, a } = annotation.color;
    expect(api._FPDFPageObj_SetStrokeColor).toHaveBeenCalledWith(border, r, g, b, a);
    expect(api._FPDFPageObj_SetFillColor).toHaveBeenCalledWith(text, r, g, b, a);
    expect(api._FPDFPath_SetDrawMode).toHaveBeenCalledWith(border, 0, 1);
    expect(api._FPDFPageObj_SetStrokeWidth).toHaveBeenCalledWith(border, 2.5);
    expectStampGeometry(outline, 120 - 2.5, 48 - 2.5);
    expectStampGeometry(ink, inkWidth + 0.08 * 13 * (preset.length - 1), 12);
    expect(api._FPDFPageObj_Destroy).not.toHaveBeenCalled();
  });

  it("keeps the tilt relative to the displayed page after a 90-degree rotation and crop", () => {
    const { pdfium, outline, ink } = fixture(42);
    // Display-right maps to PDF up. The crop starts at (30, 20) in PDF points.
    Object.assign(pdfium, {
      // biome-ignore lint/style/useNamingConvention: PDFium C ABI symbol
      _FPDF_DeviceToPage(
        _page: number,
        _startX: number,
        _startY: number,
        width: number,
        height: number,
        _rotate: number,
        dx: number,
        dy: number,
        outX: number,
        outY: number,
      ) {
        pdfium.HEAPF64[outX >> 3] = 30 + (800 * dy) / height;
        pdfium.HEAPF64[outY >> 3] = 20 + (600 * dx) / width;
        return 1;
      },
    });
    const rotated: PageInfo = { ...page, rotation: 90 };
    createAnnotationPageObjects(pdfium, 1, 2, rotated, stamp("DRAFT"));
    const frame = { x: 206, y: 230, angle: 96 };
    expectStampGeometry(outline, 117.5, 45.5, frame);
    expectStampGeometry(ink, 46.16, 12, frame);
  });

  it.each(["_FPDFText_SetText", "_FPDFPageObj_GetBounds", "_FPDFPageObj_SetFillColor"] as const)(
    "destroys each uncommitted stamp object exactly once when %s fails",
    (method) => {
      const { api, pdfium, created } = fixture(74);
      api[method].mockReturnValueOnce(0);
      expect(() => createAnnotationPageObjects(pdfium, 1, 2, page, stamp("APPROVED"))).toThrow(
        expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
      );
      expect(created).toContain(text);
      const destroyed = api._FPDFPageObj_Destroy.mock.calls.map(([handle]) => handle);
      expect(destroyed.sort()).toEqual(created.sort());
    },
  );

  it("releases both objects if the text writer throws before returning its handle", () => {
    const { api, pdfium } = fixture(74);
    const failure = new Error("simulated writer error");
    api._FPDFText_SetText.mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => createAnnotationPageObjects(pdfium, 1, 2, page, stamp("APPROVED"))).toThrow(
      failure,
    );
    expect(api._FPDFPageObj_Destroy.mock.calls).toEqual([[text], [border]]);
  });

  it("releases the border if its style cannot be written", () => {
    const { api, pdfium } = fixture(42);
    api._FPDFPageObj_SetStrokeWidth.mockReturnValueOnce(0);
    expect(() => createAnnotationPageObjects(pdfium, 1, 2, page, stamp("DRAFT"))).toThrow(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    expect(api._FPDFPageObj_Destroy).toHaveBeenCalledExactlyOnceWith(border);
  });

  it("does not apply the flattened stamp tilt to the editable annotation appearance", () => {
    const { pdfium, outline, label } = fixture(42);
    const objects = createAnnotationPageObjects(
      pdfium,
      1,
      2,
      page,
      stamp("DRAFT"),
      undefined,
      "annotation",
    );
    expect(objects).toEqual([border, text]);
    expect(label.value).toBe("DRAFT");
    expectStampGeometry(outline, 117.5, 45.5, { x: 210, y: 624, angle: 0 });
  });

  it("preserves a decoded image stamp even when its label matches a text preset", () => {
    const { api, pdfium, label, outline } = fixture(74);
    const url = "data:image/png;base64,AAAA";
    const decoded = new Map([
      [url, { width: 1, height: 1, rgba: new Uint8ClampedArray([15, 98, 42, 255]) }],
    ]);
    const objects = createAnnotationPageObjects(
      pdfium,
      1,
      2,
      page,
      stamp("APPROVED", url),
      decoded,
    );
    expect(objects).toEqual([image]);
    expect(api._FPDFImageObj_SetBitmap).toHaveBeenCalledExactlyOnceWith(0, 0, image, bitmap);
    expect(api._FPDFImageObj_SetMatrix).toHaveBeenCalledExactlyOnceWith(
      image,
      120,
      0,
      0,
      48,
      150,
      600,
    );
    expect(api._FPDFBitmap_Destroy).toHaveBeenCalledWith(bitmap);
    expect(label.value).toBe("");
    expect(outline).toEqual([]);
  });
});
