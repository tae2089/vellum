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
    expect(result).toEqual({ pagesModified: 1, removedObjects: 1, appliedRegions: 1 });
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
