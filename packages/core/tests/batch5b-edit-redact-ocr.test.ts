import { describe, expect, it, vi } from "vitest";
import { VellumContentEditOverlayElement } from "../../ui/src/components/content-edit-overlay.js";
import { ContentEditHistory } from "../src/content-edit-history.js";
import { exportSearchablePdf } from "../src/searchable-pdf.js";
import {
  extractPageTextObjects,
  type PdfiumTextEditBindings,
  replacePageTextObject,
} from "../src/worker/pdfium-content-edit.js";
import {
  extractPageImageObjects,
  type PdfiumImageEditBindings,
  transformPageImageObject,
} from "../src/worker/pdfium-image-edit.js";
import { scrubRedactedFieldValues } from "../src/worker/pdfium-redaction-scrub.js";

function encodeLatin1(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i] ?? 0);
  return out;
}

describe("Batch 5b regressions (#399, #400, #416, #419, #423, #440)", () => {
  it("#399 burns OCR text in true page-tree order, preserves indirect /Resources, and encodes Korean UTF-16BE", () => {
    const pdf = encodeLatin1(
      [
        "%PDF-1.7",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [5 0 R 3 0 R] /Count 2 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources 6 0 R >> endobj",
        "4 0 obj << /Length 4 >>\nstream\nq Q\nendstream endobj",
        "5 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /ProcSet [/PDF] >> >> endobj",
        "6 0 obj << /Font << /F0 7 0 R >> >> endobj",
        "7 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
        "xref\n0 8\n0000000000 65535 f ",
        "trailer << /Size 8 /Root 1 0 R >>",
        "startxref\n320\n%%EOF\n",
      ].join("\n"),
    );

    const updated = exportSearchablePdf(
      pdf,
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "계약서",
              rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
              confidence: 0.99,
            },
          ],
        },
        {
          pageIndex: 1,
          words: [
            {
              text: "SecondPage",
              rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
              confidence: 0.99,
            },
          ],
        },
      ],
      [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
    );

    const tail = decodeLatin1(updated.subarray(pdf.length));
    // Page 0 in /Kids is object 5; page 1 is object 3 with indirect /Resources 6 0 R.
    // Objects 11/12 wrap existing content streams in q/Q (#536).
    expect(tail).toMatch(
      /5 0 obj\n<< \/Type \/Page .*\/Resources << \/Font << \/F_OCR 10 0 R >>\s+\/ProcSet \[\s*\/PDF\s*\] >>\s+\/Contents 13 0 R >>/,
    );
    expect(tail).toMatch(
      /3 0 obj\n<< \/Type \/Page .*\/Contents \[11 0 R 4 0 R 12 0 R 14 0 R\].*\/Resources 6 0 R >>/,
    );
    expect(tail).toMatch(/6 0 obj\n\s*<< \/Font << \/F_OCR 10 0 R\s+\/F0 7 0 R >> >>/);
    // Korean "계약서" UTF-16BE hex (no BOM)
    expect(tail).toContain("<ACC4C57DC11C> Tj");
    expect(tail).toContain("/Subtype /Type0");
    expect(tail).toContain("/ToUnicode");
  });

  it("#399 rejects compressed /ObjStm PDFs with PAGE_OPERATION_FAILED instead of silently dropping OCR text", () => {
    const objStmPdf = encodeLatin1(
      [
        "%PDF-1.7",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /ObjStm /N 1 /First 5 >>\nstream\n3 0 \nendstream endobj",
        "trailer << /Size 3 /Root 1 0 R >>",
        "startxref\n80\n%%EOF\n",
      ].join("\n"),
    );

    expect(() =>
      exportSearchablePdf(
        objStmPdf,
        [
          {
            pageIndex: 0,
            words: [
              {
                text: "계약서",
                rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
                confidence: 0.99,
              },
            ],
          },
        ],
        [{ width: 600, height: 800 }],
      ),
    ).toThrowError(/\/ObjStm/);
  });

  it("#400 refuses silent fallback to ASCII Type1 fonts for non-ASCII text and keeps original object", () => {
    const heap = new Uint8Array(1024);
    const f32 = new Float32Array(heap.buffer);
    let cursor = 16;
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const pdfium = {
      HEAPU8: heap,
      HEAPF32: f32,
      _malloc: vi.fn((size: number) => {
        const ptr = cursor;
        cursor += Math.ceil(size / 4) * 4;
        return ptr;
      }),
      _free: vi.fn(),
      _FPDF_LoadPage: vi.fn(() => 10),
      _FPDF_ClosePage: vi.fn(),
      _FPDFPage_GetObject: vi.fn(() => 100),
      _FPDFPageObj_GetType: vi.fn(() => 1),
      _FPDFText_SetText: vi.fn(() => 0),
      _FPDFPageObj_NewTextObj: vi.fn(() => 200),
      _FPDFPage_RemoveObject: vi.fn(),
      _FPDFPageObj_Destroy: vi.fn(),
      _FPDFPage_GenerateContent: vi.fn(),
    } as unknown as PdfiumTextEditBindings;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const res = replacePageTextObject(pdfium, 1, 0, 0, "한글 제목");
    expect(res).toEqual({ replaced: false, usedFallbackFont: false, newObjectIndex: -1 });
    expect(pdfium._FPDFPageObj_NewTextObj).not.toHaveBeenCalled();
    expect(pdfium._FPDFPage_RemoveObject).not.toHaveBeenCalled();
    expect(pdfium._FPDFPageObj_Destroy).not.toHaveBeenCalled();
  });

  it("#416 scrubs /V, /DV, /RV only for matching full qualified field name and rejects /Encrypt PDFs", () => {
    const pdf = encodeLatin1(
      [
        "%PDF-1.7",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj",
        "3 0 obj << /Fields [4 0 R 6 0 R] >> endobj",
        "4 0 obj << /T (person) /Kids [5 0 R] >> endobj",
        "5 0 obj << /T (ssn) /V (123-45-6789) /DV (111-11-1111) /RV <313233> >> endobj",
        "6 0 obj << /T (other) /Kids [7 0 R] >> endobj",
        "7 0 obj << /T (ssn) /Parent 6 0 R /V (987-65-4321) /DV (999-99-9999) >> endobj",
        "trailer << /Size 8 /Root 1 0 R >>",
        "startxref\n320\n%%EOF\n",
      ].join("\n"),
    );

    const scrubbed = decodeLatin1(scrubRedactedFieldValues(pdf, new Set(["person.ssn"])));
    expect(scrubbed).toMatch(/5 0 obj << \/T \(ssn\)\s+>> endobj/);
    expect(scrubbed).toContain(
      "7 0 obj << /T (ssn) /Parent 6 0 R /V (987-65-4321) /DV (999-99-9999) >>",
    );

    const encrypted = encodeLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Size 2 /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n",
    );
    expect(() => scrubRedactedFieldValues(encrypted, new Set(["person.ssn"]))).toThrowError(
      /encrypted PDF/,
    );
  });

  it("#419 remaps ContentEditHistory and overlay indices after fallback object replacement", () => {
    const history = new ContentEditHistory();
    history.push({ kind: "replace-text", pageIndex: 0, objectIndex: 0, before: "A", after: "B" });
    history.push({ kind: "replace-text", pageIndex: 0, objectIndex: 2, before: "C", after: "D" });
    history.push({ kind: "replace-text", pageIndex: 1, objectIndex: 0, before: "X", after: "Y" });
    history.remapObjectIndex(0, 0, 2);

    expect(history.undo()).toMatchObject({ pageIndex: 1, objectIndex: 0 });
    expect(history.undo()).toMatchObject({ pageIndex: 0, objectIndex: 1 });
    expect(history.undo()).toMatchObject({ pageIndex: 0, objectIndex: 2 });

    const overlay = new VellumContentEditOverlayElement();
    overlay.textObjects = [
      {
        objectIndex: 0,
        pageIndex: 0,
        text: "First",
        fontSize: 12,
        matrix: [1, 0, 0, 1, 0, 0],
        rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
      },
      {
        objectIndex: 1,
        pageIndex: 0,
        text: "Second",
        fontSize: 12,
        matrix: [1, 0, 0, 1, 0, 0],
        rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
      },
    ];
    const first = overlay.textObjects[0];
    if (!first) throw new Error("expected first text object");
    overlay.selectText(first);
    overlay.applyTextEdit();
    overlay.applyObjectReindex(0, 0, 1);

    expect(overlay.selected).toEqual({ kind: "text", pageIndex: 0, objectIndex: 1 });
    expect(overlay.textObjects.map((t) => ({ i: t.objectIndex, text: t.text }))).toEqual([
      { i: 1, text: "First" },
      { i: 0, text: "Second" },
    ]);
  });

  it("#423 extracts text and image bounds via _FPDF_PageToDevice for rotated/CropBox pages", () => {
    const heap = new Uint8Array(1024);
    const f32 = new Float32Array(heap.buffer);
    const i32 = new Int32Array(heap.buffer);
    let cursor = 16;
    const p2dCalls: Array<[number, number]> = [];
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
      _FPDF_LoadPage: vi.fn(() => 10),
      _FPDF_ClosePage: vi.fn(),
      _FPDFText_LoadPage: vi.fn(() => 20),
      _FPDFText_ClosePage: vi.fn(),
      _FPDFPage_CountObjects: vi.fn(() => 2),
      _FPDFPage_GetObject: vi.fn((_p: number, idx: number) => 100 + idx),
      _FPDFPageObj_GetType: vi.fn((obj: number) => (obj === 100 ? 1 : 3)),
      _FPDFPageObj_GetBounds: vi.fn((_obj: number, l: number, b: number, r: number, t: number) => {
        f32[l >> 2] = 100;
        f32[b >> 2] = 200;
        f32[r >> 2] = 300;
        f32[t >> 2] = 400;
        return 1;
      }),
      _FPDF_PageToDevice: vi.fn(
        (
          _page: number,
          _sx: number,
          _sy: number,
          _w: number,
          _h: number,
          _rot: number,
          px: number,
          py: number,
          dxPtr: number,
          dyPtr: number,
        ) => {
          p2dCalls.push([px, py]);
          // Simulate a 90° rotated / CropBox-shifted device projection
          i32[dxPtr >> 2] = Math.round(py * 10);
          i32[dyPtr >> 2] = Math.round(px * 10);
          return 1;
        },
      ),
    } as unknown as PdfiumTextEditBindings & PdfiumImageEditBindings;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const texts = extractPageTextObjects(pdfium, 1, 0, 600, 800);
    const images = extractPageImageObjects(pdfium, 1, 0, 600, 800);
    expect(p2dCalls.length).toBe(4);
    expect(texts[0]?.rect.left).toBeCloseTo(0.2);
    expect(texts[0]?.rect.top).toBeCloseTo(0.1);
    expect(texts[0]?.rect.width).toBeCloseTo(0.2);
    expect(texts[0]?.rect.height).toBeCloseTo(0.2);
    expect(images[0]?.rect.left).toBeCloseTo(0.2);
    expect(images[0]?.rect.top).toBeCloseTo(0.1);
    expect(images[0]?.rect.width).toBeCloseTo(0.2);
    expect(images[0]?.rect.height).toBeCloseTo(0.2);
  });

  it("#440 preserves rotation and horizontal flip matrix when moving/resizing an image object", () => {
    const heap = new Uint8Array(1024);
    const f32 = new Float32Array(heap.buffer);
    let cursor = 16;
    const setMatrixMock = vi.fn(() => 1);
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const pdfium = {
      HEAPU8: heap,
      HEAPF32: f32,
      _malloc: vi.fn((size: number) => {
        const ptr = cursor;
        cursor += Math.ceil(size / 4) * 4;
        return ptr;
      }),
      _free: vi.fn(),
      _FPDF_LoadPage: vi.fn(() => 10),
      _FPDF_ClosePage: vi.fn(),
      _FPDFPage_GetObject: vi.fn(() => 100),
      _FPDFPageObj_GetType: vi.fn(() => 3),
      _FPDFPageObj_GetBounds: vi.fn((_obj: number, l: number, b: number, r: number, t: number) => {
        f32[l >> 2] = 100;
        f32[b >> 2] = 100;
        f32[r >> 2] = 200;
        f32[t >> 2] = 200;
        return 1;
      }),
      _FPDFPageObj_GetMatrix: vi.fn((_obj: number, matPtr: number) => {
        // 90° CCW + horizontal flip encoded in matrix [0, -100, 100, 0, 100, 200]
        f32.set([0, -100, 100, 0, 100, 200], matPtr >> 2);
        return 1;
      }),
      _FPDFImageObj_SetMatrix: setMatrixMock,
      _FPDFPage_GenerateContent: vi.fn(),
    } as unknown as PdfiumImageEditBindings;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const ok = transformPageImageObject(
      pdfium,
      1,
      0,
      0,
      { left: 0.5, top: 0.25, width: 0.25, height: 0.25 },
      400,
      400,
    );
    expect(ok).toBe(true);
    // old box: 100x100 at (100,100); new box: 100x100 at (200,200) -> sx=1, sy=1
    expect(setMatrixMock).toHaveBeenCalledWith(100, 0, -100, 100, 0, 200, 300);
  });
});
