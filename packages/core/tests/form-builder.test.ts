import { describe, expect, it, vi } from "vitest";
import {
  appendAcroFormFieldsToPdf,
  FormBuilderController,
  validateFormFieldDrafts,
} from "../src/form-builder.js";
import { createPdfFormWidget } from "../src/worker/pdfium-form-builder.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const BASE_PDF = new TextEncoder().encode(
  [
    "%PDF-1.7",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj",
    "xref\n0 4\n0000000000 65535 f ",
    "trailer << /Size 4 /Root 1 0 R >>",
    "startxref\n100\n%%EOF\n",
  ].join("\n"),
);

describe("form-builder", () => {
  it("supports add, move, resize with clamping, validation, and JSON round-trip", () => {
    const controller = new FormBuilderController();
    const snapshots: number[] = [];
    controller.subscribe((d) => snapshots.push(d.length));

    controller.addField({
      id: "f1",
      pageIndex: 0,
      type: "text",
      name: "fullName",
      rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.05 },
      required: true,
    });
    controller.moveField("f1", 0.9, 0.95);
    const moved = controller.getField("f1");
    expect(moved?.rect.left).toBe(0.9);
    expect(moved?.rect.width).toBeCloseTo(0.1, 5);

    controller.addField({
      id: "f2",
      pageIndex: 0,
      type: "select",
      name: "fullName",
      rect: { left: 0.1, top: 0.5, width: 0.2, height: 0.05 },
      options: [],
    });

    const issues = validateFormFieldDrafts(controller.listFields());
    expect(issues.some((i) => i.code === "duplicate_name")).toBe(true);
    expect(issues.some((i) => i.code === "missing_options")).toBe(true);

    const json = controller.toJson();
    const restored = new FormBuilderController();
    restored.fromJson(json);
    expect(restored.listFields()).toHaveLength(2);
    expect(restored.removeField("f2")).toBe(true);
    expect(restored.listFields()).toHaveLength(1);
    expect(snapshots.length).toBeGreaterThanOrEqual(3);
  });

  it("appends real AcroForm Widget dictionaries and /AcroForm catalog entry", () => {
    const updated = appendAcroFormFieldsToPdf(
      BASE_PDF,
      [
        {
          id: "t1",
          pageIndex: 0,
          type: "text",
          name: "customer_name",
          rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
          defaultValue: "Alice (KR)",
          required: true,
        },
        {
          id: "s1",
          pageIndex: 0,
          type: "select",
          name: "plan",
          rect: { left: 0.1, top: 0.2, width: 0.25, height: 0.05 },
          options: ["Free", "Pro"],
        },
        {
          id: "sig1",
          pageIndex: 0,
          type: "signature",
          name: "approval_sig",
          rect: { left: 0.5, top: 0.7, width: 0.3, height: 0.1 },
        },
      ],
      [{ width: 612, height: 792 }],
    );
    const text = new TextDecoder("latin1").decode(updated);
    expect(text).toContain("/Subtype /Widget");
    expect(text).toContain("/FT /Tx");
    expect(text).toContain("/FT /Ch");
    expect(text).toContain("/Opt [(Free) (Pro)]");
    expect(text).toContain("/FT /Sig");
    expect(text).toContain("(Alice \\(KR\\))");
    expect(text).toContain("/AcroForm << /Fields [4 0 R 5 0 R 6 0 R] /NeedAppearances true >>");
    expect(text).toContain("/Prev 100");
  });

  it("creates PDFium widget annotations and cleans up allocated WASM memory", () => {
    const heap = new Uint8Array(512);
    let cursor = 16;
    const freed: number[] = [];
    // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
    const pdfium = {
      HEAPU8: heap,
      HEAPF32: new Float32Array(heap.buffer),
      _malloc: vi.fn((size: number) => {
        const ptr = cursor;
        cursor += size;
        return ptr;
      }),
      _free: vi.fn((ptr: number) => freed.push(ptr)),
      _FPDF_LoadPage: vi.fn(() => 10),
      _FPDF_ClosePage: vi.fn(),
      _FPDFPage_CreateAnnot: vi.fn(() => 20),
      _FPDFPage_CloseAnnot: vi.fn(),
      _FPDFAnnot_SetRect: vi.fn(),
      _FPDFAnnot_SetStringValue: vi.fn(),
      _FPDFPage_GenerateContent: vi.fn(),
      _FPDFPage_GetAnnotCount: vi.fn(() => 3),
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

    const idx = createPdfFormWidget(
      pdfium,
      1,
      {
        id: "w1",
        pageIndex: 0,
        type: "text",
        name: "email",
        rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
        defaultValue: "a@b.test",
      },
      600,
      800,
    );
    expect(idx).toBe(2);
    expect(freed).toHaveLength(5);
  });
});
