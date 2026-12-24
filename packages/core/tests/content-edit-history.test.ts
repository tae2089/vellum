import { describe, expect, it, vi } from "vitest";
import { ContentEditHistory } from "../src/content-edit-history.js";
import {
  extractPageImageObjects,
  type PdfiumImageEditBindings,
  reflowParagraphLines,
  transformPageImageObject,
} from "../src/worker/pdfium-image-edit.js";

describe("content-edit-history & image edit", () => {
  it("tracks Undo/Redo and clears redo stack on new edit", () => {
    const h = new ContentEditHistory(10);
    h.push({ kind: "replace-text", pageIndex: 0, objectIndex: 1, before: "A", after: "B" });
    h.push({ kind: "replace-text", pageIndex: 0, objectIndex: 1, before: "B", after: "C" });
    expect(h.getState()).toEqual({ canUndo: true, canRedo: false, undoCount: 2, redoCount: 0 });
    expect(h.undo()?.kind).toBe("replace-text");
    expect(h.getState().canRedo).toBe(true);
    h.push({
      kind: "transform-image",
      pageIndex: 0,
      objectIndex: 2,
      before: { left: 0, top: 0, width: 0.2, height: 0.2 },
      after: { left: 0.1, top: 0.1, width: 0.3, height: 0.3 },
    });
    expect(h.getState().redoCount).toBe(0);
    expect(h.redo()).toBeNull();
  });

  it("extracts and transforms PDF image objects via matrix API", () => {
    const heap = new Uint8Array(256);
    const f32 = new Float32Array(heap.buffer);
    const i32 = new Int32Array(heap.buffer);
    let cursor = 16;
    const setMatrix = vi.fn(() => 1);
    const generate = vi.fn();

    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const pdfium = {
      HEAPU8: heap,
      HEAPF32: f32,
      HEAP32: i32,
      _malloc: vi.fn((size: number) => {
        const ptr = cursor;
        cursor += Math.ceil(size / 4) * 4;
        return ptr;
      }),
      _free: vi.fn(),
      _FPDF_LoadPage: vi.fn(() => 1),
      _FPDF_ClosePage: vi.fn(),
      _FPDFPage_CountObjects: vi.fn(() => 1),
      _FPDFPage_GetObject: vi.fn(() => 50),
      _FPDFPageObj_GetType: vi.fn(() => 3),
      _FPDFPageObj_GetBounds: vi.fn((_o: number, l: number, b: number, r: number, t: number) => {
        f32[l >> 2] = 60;
        f32[b >> 2] = 400;
        f32[r >> 2] = 240;
        f32[t >> 2] = 600;
        return 1;
      }),
      _FPDFImageObj_GetImagePixelSize: vi.fn((_o: number, w: number, h: number) => {
        i32[w >> 2] = 800;
        i32[h >> 2] = 600;
        return 1;
      }),
      _FPDFImageObj_SetMatrix: setMatrix,
      _FPDFPage_GenerateContent: generate,
    } as unknown as PdfiumImageEditBindings;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const imgs = extractPageImageObjects(pdfium, 1, 0, 600, 800);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.pixelWidth).toBe(800);
    expect(imgs[0]?.rect).toEqual({ left: 0.1, top: 0.25, width: 0.3, height: 0.25 });

    const ok = transformPageImageObject(
      pdfium,
      1,
      0,
      0,
      { left: 0.2, top: 0.1, width: 0.5, height: 0.25 },
      600,
      800,
    );
    expect(ok).toBe(true);
    expect(setMatrix).toHaveBeenCalledWith(50, 300, 0, 0, 200, 120, 520);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("reflows paragraph lines with Latin and CJK width estimation", () => {
    const wrapped = reflowParagraphLines("Hello world from Vellum PDF inline editor", 100, 12);
    expect(wrapped.length).toBeGreaterThanOrEqual(2);
    expect(wrapped.join(" ")).toBe("Hello world from Vellum PDF inline editor");
  });
});
