import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import { extractPageFormFields, updatePageFormFieldValue } from "../src/worker/pdfium-forms.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function encodeUtf16(text: string): Uint8Array {
  const buf = new Uint8Array((text.length + 1) * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    buf[i * 2] = code & 0xff;
    buf[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return buf;
}

function createMockPdfium(fieldValue = "홍길동") {
  const mem = new Uint8Array(65536);
  let nextPtr = 64;
  const malloc = (size: number) => {
    const aligned = (nextPtr + 7) & ~7;
    nextPtr = aligned + size;
    return aligned;
  };
  const writeUtf16 = (text: string, ptr: number, len: number) => {
    const bytes = encodeUtf16(text);
    if (ptr && len >= bytes.byteLength) mem.set(bytes, ptr);
    return bytes.byteLength;
  };

  const calls: string[] = [];
  const sampleBytes = new Uint8Array([37, 80, 68, 70, 45]);
  // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
  const mod = {
    HEAPU8: mem,
    HEAP32: new Int32Array(mem.buffer),
    HEAPF32: new Float32Array(mem.buffer),
    HEAPF64: new Float64Array(mem.buffer),
    _malloc: malloc,
    _free: vi.fn(),
    _FPDF_LoadPage: vi.fn(() => 10),
    _FPDF_ClosePage: vi.fn(),
    _FPDFDOC_InitFormFillEnvironment: vi.fn(() => 99),
    _FPDFDOC_ExitFormFillEnvironment: vi.fn(),
    _FORM_OnAfterLoadPage: vi.fn(),
    _FORM_OnBeforeClosePage: vi.fn(),
    _FPDFPage_GetAnnotCount: vi.fn(() => 2),
    _FPDFPage_GetAnnot: vi.fn((_p: number, idx: number) => 100 + idx),
    _FPDFPage_CloseAnnot: vi.fn(),
    _FPDFAnnot_GetSubtype: vi.fn(() => 20),
    _FPDFAnnot_GetRect: vi.fn((annot: number, ptr: number) => {
      const f = new Float32Array(mem.buffer);
      const b = ptr >> 2;
      if (annot === 100) {
        f[b] = 50;
        f[b + 1] = 640;
        f[b + 2] = 250;
        f[b + 3] = 600;
      } else {
        f[b] = 50;
        f[b + 1] = 520;
        f[b + 2] = 70;
        f[b + 3] = 500;
      }
      return 1;
    }),
    _FPDFAnnot_GetFormFieldType: vi.fn((_f: number, annot: number) => (annot === 100 ? 6 : 2)),
    _FPDFAnnot_GetFormFieldFlags: vi.fn(() => 0),
    _FPDFAnnot_GetFormFieldName: vi.fn((_f: number, annot: number, p: number, l: number) =>
      writeUtf16(annot === 100 ? "name" : "agree", p, l),
    ),
    _FPDFAnnot_GetFormFieldValue: vi.fn((_f: number, annot: number, p: number, l: number) =>
      writeUtf16(annot === 100 ? fieldValue : "Yes", p, l),
    ),
    _FPDFAnnot_GetFormFieldExportValue: vi.fn((_f: number, _a: number, p: number, l: number) =>
      writeUtf16("Yes", p, l),
    ),
    _FPDFAnnot_IsChecked: vi.fn(() => 1),
    _FPDFAnnot_GetOptionCount: vi.fn(() => 0),
    _FPDFAnnot_GetOptionLabel: vi.fn(() => 0),
    _FPDFAnnot_SetStringValue: vi.fn(() => {
      calls.push("SetStringValue");
      return 1;
    }),
    _FPDFAnnot_SetAP: vi.fn(() => {
      calls.push("SetAP");
      return 1;
    }),
    _FPDFPage_GenerateContent: vi.fn(() => {
      calls.push("GenerateContent");
      return 1;
    }),
    _FPDF_LoadMemDocument: vi.fn(() => {
      calls.push("LoadMemDocument");
      return 777;
    }),
    _FPDF_CloseDocument: vi.fn(() => calls.push("CloseDocument")),
    _FPDFPage_CreateAnnot: vi.fn(() => {
      calls.push("CreateAnnot");
      return 201;
    }),
    _FPDFAnnot_SetRect: vi.fn(() => 1),
    _FPDFAnnot_SetColor: vi.fn(() => 1),
    _FPDFAnnot_AddInkStroke: vi.fn(() => 0),
    _FPDFAnnot_AppendAttachmentPoints: vi.fn(() => {
      calls.push("AppendAttachmentPoints");
      return 1;
    }),
    _FPDFAnnot_AppendObject: vi.fn(() => {
      calls.push("AppendObject");
      return 1;
    }),
    _FPDFPageObj_CreateNewRect: vi.fn(() => {
      calls.push("CreateNewRect");
      return 301;
    }),
    _FPDFPageObj_GetBounds: (_obj: number, ptr: number) => {
      new Float32Array(mem.buffer).set([0, 0, 73, 10], ptr >> 2);
      return 1;
    },
    _FPDFPageObj_SetStrokeColor: vi.fn(() => 1),
    _FPDFPageObj_SetStrokeWidth: vi.fn(() => 1),
    _FPDFPageObj_NewTextObj: vi.fn(() => 302),
    _FPDFText_SetText: vi.fn(() => 1),
    _FPDFPageObj_Transform: vi.fn(),
    _FPDFPageObj_SetFillColor: vi.fn(() => 1),
    _FPDFPageObj_CreateNewPath: vi.fn(() => 808),
    _FPDFPath_LineTo: vi.fn(() => 1),
    _FPDFPath_SetDrawMode: vi.fn(() => 1),
    _FPDFPage_InsertObject: vi.fn(() => {
      calls.push("InsertObject");
    }),
    _FPDFPage_Flatten: vi.fn(() => {
      calls.push("Flatten");
      return 1;
    }),
    addFunction: vi.fn((cb: (_p: number, data: number, size: number) => number) => {
      const p = malloc(sampleBytes.byteLength);
      mem.set(sampleBytes, p);
      cb(0, p, sampleBytes.byteLength);
      return 55;
    }),
    removeFunction: vi.fn(),
    _FPDF_SaveAsCopy: vi.fn(() => 1),
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

  return { mod, calls };
}

describe("pdfium-forms & pdfium-annot-export", () => {
  it("extracts text and checkbox AcroForm fields with normalized coordinates", () => {
    const { mod } = createMockPdfium();
    const fields = extractPageFormFields(mod, 1, 0, 500, 800);
    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({
      name: "name",
      type: "text",
      value: "홍길동",
      rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
    });
    expect(fields[1]).toMatchObject({
      name: "agree",
      type: "checkbox",
      checked: true,
    });
  });

  it("updates form field string and checkbox values without clearing appearance stream (#200)", () => {
    const { mod, calls } = createMockPdfium();
    expect(updatePageFormFieldValue(mod, 1, 0, 0, "김철수")).toBe(true);
    expect(calls).toContain("SetStringValue");
    expect(calls).not.toContain("SetAP");
    expect(calls).toContain("GenerateContent");
  });

  it("uses FORM_* interaction APIs for checkbox, radio, and text fields when available (#200)", () => {
    const { mod, calls } = createMockPdfium();
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const ext = mod as PdfiumModule & {
      _FORM_OnMouseMove?: (...args: number[]) => number;
      _FORM_OnLButtonDown?: (...args: number[]) => number;
      _FORM_OnLButtonUp?: (...args: number[]) => number;
      _FORM_SetFocusedAnnot?: (...args: number[]) => number;
      _FORM_SelectAllText?: (...args: number[]) => number;
      _FORM_ReplaceSelection?: (...args: number[]) => void;
      _FORM_ForceToKillFocus?: (...args: number[]) => number;
    };
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
    ext._FORM_OnMouseMove = vi.fn(() => 1);
    ext._FORM_OnLButtonDown = vi.fn(() => 1);
    ext._FORM_OnLButtonUp = vi.fn(() => 1);
    ext._FORM_SetFocusedAnnot = vi.fn(() => 1);
    ext._FORM_SelectAllText = vi.fn(() => 1);
    ext._FORM_ReplaceSelection = vi.fn();
    ext._FORM_ForceToKillFocus = vi.fn(() => 1);

    // Checkbox currently checked=1, setting false should click center
    expect(updatePageFormFieldValue(ext, 1, 0, 1, false)).toBe(true);
    expect(ext._FORM_OnLButtonDown).toHaveBeenCalledWith(99, 10, 0, 60, 510);
    expect(ext._FORM_OnLButtonUp).toHaveBeenCalledWith(99, 10, 0, 60, 510);
    expect(ext._FORM_ForceToKillFocus).toHaveBeenCalled();

    // Radio currently unchecked, setting true should click center
    vi.mocked(ext._FPDFAnnot_GetFormFieldType).mockReturnValueOnce(3);
    vi.mocked(ext._FPDFAnnot_IsChecked).mockReturnValueOnce(0);
    expect(updatePageFormFieldValue(ext, 1, 0, 1, true)).toBe(true);
    expect(ext._FORM_OnLButtonDown).toHaveBeenCalledTimes(2);

    // Text field uses SetFocusedAnnot + SelectAllText + ReplaceSelection + ForceToKillFocus
    expect(updatePageFormFieldValue(ext, 1, 0, 0, "홍길동")).toBe(true);
    expect(ext._FORM_SetFocusedAnnot).toHaveBeenCalledWith(99, 100);
    expect(ext._FORM_SelectAllText).toHaveBeenCalledWith(99, 10);
    expect(ext._FORM_ReplaceSelection).toHaveBeenCalled();
    expect(calls).not.toContain("SetAP");
  });

  it("refuses to silently drop Unicode when the rasterizer is unavailable #2266", () => {
    const { mod } = createMockPdfium();
    expect(() =>
      bakeAnnotationsAndSave(mod, 1, [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }], [], {
        includeAnnotations: true,
        flatten: true,
      }),
    ).toThrow(/Unicode rasterizer/);
  });
  it("bakes annotations and flattens onto a cloned temp document preserving outlines (#218, #199)", () => {
    const { mod, calls } = createMockPdfium("QA");
    const annots: Annotation[] = [
      {
        id: "a1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.05 },
        color: { r: 255, g: 220, b: 0, a: 180 },
        author: null,
        createdAt: null,
        kind: { type: "underline", quads: [] },
      },
      {
        id: "a2",
        pageIndex: 0,
        rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.1 },
        color: { r: 0, g: 120, b: 255, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "stamp", label: "APPROVED" },
      },
    ];
    const out = bakeAnnotationsAndSave(
      mod,
      1,
      [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
      annots,
      { includeAnnotations: true, flatten: true },
    );
    expect(out.byteLength).toBe(5);
    expect(calls).toContain("LoadMemDocument");
    expect(calls).toContain("Flatten");
    expect(calls).toContain("InsertObject");
    expect(calls).toContain("CloseDocument");
  });

  it("writes QuadPoints and appearance objects for markup and extended annotation kinds (#199)", () => {
    const { mod, calls } = createMockPdfium();
    const annots: Annotation[] = [
      {
        id: "h1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.05 },
        color: { r: 255, g: 255, b: 0, a: 128 },
        author: null,
        createdAt: null,
        kind: { type: "highlight", quads: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.05 }] },
      },
      {
        id: "s1",
        pageIndex: 0,
        rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: "Signer",
        createdAt: null,
        kind: { type: "signature", imageDataUrl: null },
      },
      {
        id: "w1",
        pageIndex: 0,
        rect: { x: 0.3, y: 0.4, width: 0.3, height: 0.1 },
        color: { r: 128, g: 128, b: 128, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "watermark", text: "DRAFT", opacity: 0.5, rotationDeg: 45 },
      },
    ];

    bakeAnnotationsAndSave(
      mod,
      1,
      [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
      annots,
      { includeAnnotations: true, flatten: false },
    );
    expect(calls).toContain("AppendAttachmentPoints");
    expect(calls).toContain("AppendObject");
  });

  it("throws instead of saving a stand-in when a line or polygon cannot be written (#4623)", () => {
    const shapes: Annotation[] = [
      {
        id: "ar1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.5, width: 0.2, height: 0.1 },
        color: { r: 255, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "arrow", start: { x: 0.1, y: 0.5 }, end: { x: 0.3, y: 0.6 }, strokeWidth: 2 },
      },
      {
        id: "p1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.6, width: 0.2, height: 0.2 },
        color: { r: 0, g: 180, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: {
          type: "polygon",
          vertices: [
            { x: 0.1, y: 0.6 },
            { x: 0.3, y: 0.6 },
            { x: 0.2, y: 0.8 },
          ],
          strokeWidth: 2,
        },
      },
    ];
    for (const shape of shapes) {
      // The bytes this mock saves are not a PDF, so there is no annotation to turn into a shape.
      const { mod, calls } = createMockPdfium();
      expect(() =>
        bakeAnnotationsAndSave(
          mod,
          1,
          [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
          [shape],
          { includeAnnotations: true, flatten: false },
        ),
      ).toThrowError(expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }));
      expect(calls).toContain("AppendObject");
    }
  });

  it("throws explicit errors when temp doc load fails or annotation type is unsupported (#173, #199)", () => {
    const { mod } = createMockPdfium();
    vi.mocked(mod._FPDF_LoadMemDocument).mockReturnValueOnce(0);
    expect(() =>
      bakeAnnotationsAndSave(mod, 1, [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }], [], {
        includeAnnotations: true,
      }),
    ).toThrowError(expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }));

    // Unapplied redactions are skipped during export instead of throwing (#293).
    const unappliedRedact: Annotation = {
      id: "r1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "redact", overlayText: null, applied: false },
    };
    const { mod: okMod } = createMockPdfium({
      loadedPages: [{ annots: [] }],
      saveBytes: new Uint8Array([37, 80, 68, 70]),
    });
    expect(() =>
      bakeAnnotationsAndSave(
        okMod,
        1,
        [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
        [unappliedRedact],
        { includeAnnotations: true, flatten: false },
      ),
    ).not.toThrow();
  });
});
