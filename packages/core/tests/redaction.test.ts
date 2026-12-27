import { describe, expect, it, vi } from "vitest";
import type { RedactionRegion } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, PageInfo } from "../src/types.js";
import {
  applyPdfRedactions,
  denormalizeToPdfRect,
  pdfBoxesIntersect,
} from "../src/worker/pdfium-redaction.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function createMockPdfium() {
  const mem = new ArrayBuffer(256);
  const heapF32 = new Float32Array(mem);
  const objects = new Map<number, [number, number, number, number]>([
    [101, [60, 680, 220, 710]], // overlaps target
    [102, [60, 100, 220, 140]], // far below target
  ]);
  const objList = [101, 102];
  const freed: number[] = [];

  // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
  const pdfium = {
    HEAPF32: heapF32,
    _malloc: () => 16,
    _free: (ptr: number) => freed.push(ptr),
    _FPDF_LoadPage: vi.fn(() => 55),
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_CountObjects: vi.fn(() => objList.length),
    _FPDFPage_GetObject: vi.fn((_p: number, idx: number) => objList[idx] ?? 0),
    _FPDFPageObj_GetBounds: vi.fn((obj: number, l: number, b: number, r: number, t: number) => {
      const box = objects.get(obj);
      if (!box) return 0;
      heapF32[l >> 2] = box[0];
      heapF32[b >> 2] = box[1];
      heapF32[r >> 2] = box[2];
      heapF32[t >> 2] = box[3];
      return 1;
    }),
    _FPDFPage_RemoveObject: vi.fn(() => 1),
    _FPDFPageObj_Destroy: vi.fn(),
    _FPDFPageObj_CreateNewRect: vi.fn(() => 999),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPath_SetDrawMode: vi.fn(() => 1),
    _FPDFPage_InsertObject: vi.fn(),
    _FPDFPage_GenerateContent: vi.fn(() => 1),
    _FPDFPage_GetAnnotCount: vi.fn(() => 0),
    _FPDFPage_GetAnnot: vi.fn(() => 0),
    _FPDFAnnot_GetRect: vi.fn(() => 0),
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols

  return { pdfium, freed };
}

describe("pdfium-redaction", () => {
  it("converts normalized top-left rect to PDF bottom-left box and checks intersection", () => {
    const box = denormalizeToPdfRect({ x: 0.1, y: 0.1, width: 0.3, height: 0.05 }, 600, 800);
    expect(box.left).toBeCloseTo(60);
    expect(box.right).toBeCloseTo(240);
    expect(box.top).toBeCloseTo(720);
    expect(box.bottom).toBeCloseTo(680);

    expect(pdfBoxesIntersect(box, { left: 100, bottom: 690, right: 300, top: 710 })).toBe(true);
    expect(pdfBoxesIntersect(box, { left: 240, bottom: 680, right: 300, top: 720 })).toBe(false);
    expect(pdfBoxesIntersect(box, { left: 100, bottom: 100, right: 200, top: 200 })).toBe(false);
  });

  it("removes only intersecting PDF objects and commits solid black mask rect", () => {
    const { pdfium, freed } = createMockPdfium();
    const pages: PageInfo[] = [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }];
    const regions: RedactionRegion[] = [
      { pageIndex: 0, rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.06 } },
    ];

    const result = applyPdfRedactions(pdfium, 1, pages, regions);
    expect(result).toMatchObject({ pagesModified: 1, removedObjects: 1, appliedRegions: 1 });
    expect(result.warnings?.length).toBeGreaterThan(0);
    expect(pdfium._FPDFPage_RemoveObject).toHaveBeenCalledTimes(1);
    expect(pdfium._FPDFPage_RemoveObject).toHaveBeenCalledWith(55, 101);
    expect(pdfium._FPDFPageObj_Destroy).toHaveBeenCalledWith(101);
    expect(pdfium._FPDFPageObj_SetFillColor).toHaveBeenCalledWith(999, 0, 0, 0, 255);
    expect(pdfium._FPDFPath_SetDrawMode).toHaveBeenCalledWith(999, 2, 0);
    expect(pdfium._FPDFPage_InsertObject).toHaveBeenCalledWith(55, 999);
    expect(pdfium._FPDFPage_GenerateContent).toHaveBeenCalledWith(55);
    expect(pdfium._FPDF_ClosePage).toHaveBeenCalledWith(55);
    expect(freed).toEqual([16]);

    expect(() =>
      applyPdfRedactions(pdfium, 1, pages, [
        { pageIndex: 5, rect: { x: 0, y: 0, width: 0.2, height: 0.2 } },
      ]),
    ).toThrowError(expect.objectContaining({ code: "INVALID_PAGE_INDEX" }));
  });

  it("maps rotated and CropBox coordinates accurately (#196)", () => {
    const box90 = denormalizeToPdfRect({ x: 0.1, y: 0.2, width: 0.2, height: 0.1 }, 800, 600, 90);
    expect(box90.left).toBeCloseTo(120);
    expect(box90.right).toBeCloseTo(180);
    expect(box90.bottom).toBeCloseTo(80);
    expect(box90.top).toBeCloseTo(240);

    const box180 = denormalizeToPdfRect({ x: 0.1, y: 0.2, width: 0.2, height: 0.1 }, 600, 800, 180);
    expect(box180.left).toBeCloseTo(420);
    expect(box180.right).toBeCloseTo(540);
    expect(box180.bottom).toBeCloseTo(160);
    expect(box180.top).toBeCloseTo(240);

    const cropBox = { left: 100, bottom: 300, right: 500, top: 750 };
    const boxCrop = denormalizeToPdfRect(
      { x: 0.25, y: 0.2, width: 0.5, height: 0.2 },
      400,
      450,
      0,
      cropBox,
    );
    expect(boxCrop.left).toBeCloseTo(200);
    expect(boxCrop.right).toBeCloseTo(400);
    expect(boxCrop.bottom).toBeCloseTo(570);
    expect(boxCrop.top).toBeCloseTo(660);
  });

  it("uses FPDF_DeviceToPage when available for rotated/cropped pages (#196)", () => {
    const { pdfium } = createMockPdfium();
    const mem = new ArrayBuffer(256);
    const heapF64 = new Float64Array(mem);
    const heapF32 = new Float32Array(mem);
    // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
    const ext = pdfium as PdfiumModule & {
      _FPDF_DeviceToPage?: (...args: number[]) => number;
    };
    // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols
    ext.HEAPF64 = heapF64;
    ext.HEAPF32 = heapF32;
    ext._malloc = () => 32;
    ext._FPDF_DeviceToPage = vi.fn(
      (
        _page: number,
        _sx: number,
        _sy: number,
        _w: number,
        _h: number,
        _rot: number,
        dx: number,
        dy: number,
        pxPtr: number,
        pyPtr: number,
      ) => {
        heapF64[pxPtr >> 3] = 100 + dx * 0.04;
        heapF64[pyPtr >> 3] = 300 + dy * 0.045;
        return 1;
      },
    );

    const result = applyPdfRedactions(
      ext,
      1,
      [{ pageIndex: 0, width: 400, height: 450, rotation: 90 }],
      [{ pageIndex: 0, rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } }],
    );
    expect(result.appliedRegions).toBe(1);
    expect(ext._FPDF_DeviceToPage).toHaveBeenCalledTimes(2);
    expect(ext._FPDFPageObj_CreateNewRect).toHaveBeenCalledWith(140, 345, 80, 90);
  });

  it("removes overlapping annotations and form widgets and throws if removal fails (#201)", () => {
    const { pdfium } = createMockPdfium();
    const mem = new ArrayBuffer(512);
    const heapF32 = new Float32Array(mem);
    const heapU8 = new Uint8Array(mem);
    // biome-ignore-start lint/style/useNamingConvention: Mock matches external C ABI symbols
    const ext = pdfium as PdfiumModule & {
      _FPDFPage_RemoveAnnot?: (page: number, index: number) => number;
    };
    // biome-ignore-end lint/style/useNamingConvention: Mock matches external C ABI symbols
    ext.HEAPF32 = heapF32;
    ext.HEAPU8 = heapU8;
    let nextPtr = 64;
    ext._malloc = (size: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + size;
      return p;
    };
    ext._FPDFPage_CountObjects = vi.fn(() => 0);
    ext._FPDFPage_GetAnnotCount = vi.fn(() => 2);
    ext._FPDFPage_GetAnnot = vi.fn((_p: number, idx: number) => 200 + idx);
    ext._FPDFPage_CloseAnnot = vi.fn();
    ext._FPDFAnnot_SetStringValue = vi.fn(() => 1);
    ext._FPDFAnnot_GetRect = vi.fn((annot: number, ptr: number) => {
      const b = ptr >> 2;
      if (annot === 200) {
        heapF32[b] = 60;
        heapF32[b + 1] = 710;
        heapF32[b + 2] = 220;
        heapF32[b + 3] = 680;
      } else {
        heapF32[b] = 60;
        heapF32[b + 1] = 140;
        heapF32[b + 2] = 220;
        heapF32[b + 3] = 100;
      }
      return 1;
    });
    ext._FPDFPage_RemoveAnnot = vi.fn(() => 1);

    const res = applyPdfRedactions(
      ext,
      1,
      [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
      [{ pageIndex: 0, rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.06 } }],
    );
    expect(res).toEqual({ pagesModified: 1, removedObjects: 1, appliedRegions: 1 });
    expect(ext._FPDFAnnot_SetStringValue).toHaveBeenCalled();
    expect(ext._FPDFPage_RemoveAnnot).toHaveBeenCalledWith(55, 0);

    ext._FPDFPage_RemoveAnnot = vi.fn(() => 0);
    expect(() =>
      applyPdfRedactions(
        ext,
        1,
        [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
        [{ pageIndex: 0, rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.06 } }],
      ),
    ).toThrowError(expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }));
  });
});

describe("VellumEngine.applyRedactions", () => {
  it("guards unloaded/unsupported state and delegates non-empty regions", async () => {
    const region: RedactionRegion = {
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    };
    const adapter: DocumentAdapter = {
      id: "redact-mock",
      canHandle: () => true,
      load: vi.fn(async () => ({
        title: "doc.pdf",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
        outline: [],
      })),
      renderPage: vi.fn(async () => undefined),
      applyRedactions: vi.fn(async () => ({
        pagesModified: 1,
        removedObjects: 2,
        appliedRegions: 1,
      })),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    await expect(engine.applyRedactions([region])).rejects.toMatchObject({
      code: "DOCUMENT_NOT_LOADED",
    });

    await engine.load(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    expect(await engine.applyRedactions([])).toEqual({
      pagesModified: 0,
      removedObjects: 0,
      appliedRegions: 0,
    });
    expect(await engine.applyRedactions([region])).toEqual({
      pagesModified: 1,
      removedObjects: 2,
      appliedRegions: 1,
    });

    const plainEngine = new VellumEngine({
      adapters: [
        {
          id: "plain",
          canHandle: () => true,
          load: adapter.load,
          renderPage: adapter.renderPage,
          dispose: vi.fn(),
        },
      ],
    });
    await plainEngine.load(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await expect(plainEngine.applyRedactions([region])).rejects.toMatchObject({
      code: "PAGE_OPERATION_FAILED",
    });
  });
});
