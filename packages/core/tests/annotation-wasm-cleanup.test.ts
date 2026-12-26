import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import type { PageInfo } from "../src/types.js";
import {
  addStoreAnnotation,
  exportStoreXfdf,
  importStoreXfdf,
  removeStoreAnnotation,
  updateStoreAnnotation,
} from "../src/worker/annotation-store-bridge.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import { redactPageAnnotations } from "../src/worker/pdfium-redaction-annot.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";

const page: PageInfo = { pageIndex: 0, width: 612, height: 792, rotation: 0 };
const annotation: Annotation = {
  id: "fixture",
  pageIndex: 0,
  rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  color: { r: 80, g: 40, b: 0, a: 255 },
  author: "한글",
  createdAt: null,
  kind: { type: "freeText", text: "Draft", fontSize: 12 },
};

// biome-ignore-start lint/style/useNamingConvention: Emscripten and PDFium ABI symbols
function mockHeap() {
  const heap = new Uint8Array(65536).fill(0xcc);
  const live: number[] = [];
  let next = 128;
  let attempts = 0;
  let failAt = 0;
  return {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    HEAPF32: new Float32Array(heap.buffer),
    _malloc(size: number) {
      if (++attempts === failAt) return 0;
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      live.push(ptr);
      return ptr;
    },
    _free(ptr: number) {
      expect(live.pop()).toBe(ptr);
    },
    reset(failure = 0) {
      expect(live).toEqual([]);
      next = 128;
      heap.fill(0xcc, next);
      attempts = 0;
      failAt = failure;
    },
    get attempts() {
      return attempts;
    },
    utf8(ptr: number) {
      return new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr)));
    },
    utf16(ptr: number) {
      let end = ptr;
      while (end < heap.length && (heap[end] || heap[end + 1])) end += 2;
      return new TextDecoder("utf-16le").decode(heap.subarray(ptr, end));
    },
  };
}

/** Exercise every allocation observed on the success path, including nested native calls. */
function checkRecovery<T>(
  heap: ReturnType<typeof mockHeap>,
  run: () => T,
  checkHandles?: () => void,
) {
  const expected = run();
  const count = heap.attempts;
  expect(count).toBeGreaterThan(0);
  for (let step = 1; step <= count; step++) {
    heap.reset(step);
    expect(run, `allocation ${step}/${count}`).toThrowError(
      expect.objectContaining({ code: "RENDER_FAILED" }),
    );
    expect(heap.attempts).toBe(step);
    checkHandles?.();
    heap.reset();
    expect(run()).toEqual(expected);
    expect(heap.attempts).toBe(count);
    checkHandles?.();
  }
  heap.reset();
  return expected;
}

describe("annotation WASM temporary buffers (#1406)", () => {
  it("releases XFDF and page sizes when either allocation or the import fails", () => {
    const heap = mockHeap();
    const xfdf = "<xfdf><annots><text>메모</text></annots></xfdf>";
    const read = vi.fn((_store: number, body: number, sizes: number, replace: number) => {
      expect(heap.utf8(body)).toBe(xfdf);
      expect(heap.utf8(sizes)).toBe("[[612,792]]");
      expect(replace).toBe(1);
      return 1;
    });
    const core = {
      ...heap,
      _vellum_rs_store_import_xfdf_with_page_sizes: read,
    } as unknown as VellumCoreModule;
    const run = () => importStoreXfdf(core, 1, xfdf, [page], { mode: "replace" });
    read.mockReturnValueOnce(-1);
    expect(run).toThrowError(expect.objectContaining({ code: "XFDF_IMPORT_FAILED" }));
    heap.reset();
    expect(checkRecovery(heap, run)).toBe(1);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("keeps the Rust output string release separate from temporary store inputs", () => {
    const heap = mockHeap();
    const returned = vi.fn(() => 32);
    const release = vi.fn();
    const core = {
      ...heap,
      _vellum_rs_store_add_json: returned,
      _vellum_rs_store_update_json: () => 1,
      _vellum_rs_store_remove: () => 1,
      _vellum_rs_store_export_xfdf_with_page_sizes: returned,
      _vellum_rs_free_string: release,
      UTF8ToString: () => "fixture",
    } as unknown as VellumCoreModule;
    const run = () => [
      addStoreAnnotation(core, 1, annotation),
      updateStoreAnnotation(core, 1, annotation),
      removeStoreAnnotation(core, 1, annotation.id),
      exportStoreXfdf(core, 1, [page]),
    ];
    expect(checkRecovery(heap, run)).toEqual(["fixture", true, true, "fixture"]);
    expect(release).toHaveBeenCalledTimes(returned.mock.calls.length);
    expect(release).toHaveBeenCalledWith(32);
  });

  it.each<Annotation["kind"]>([
    annotation.kind,
    { type: "watermark", text: "Draft", opacity: 0.5, rotationDeg: 45 },
    { type: "highlight", quads: [annotation.rect, { ...annotation.rect, y: 0.5 }] },
    {
      type: "ink",
      strokeWidth: 1,
      strokes: [
        [
          { x: 0.1, y: 0.2 },
          { x: 0.2, y: 0.3 },
        ],
        [
          { x: 0.4, y: 0.5 },
          { x: 0.5, y: 0.6 },
        ],
      ],
    },
  ])("unwinds $type export, metadata and appearance buffers", (kind) => {
    const heap = mockHeap();
    const bytes = new Uint8Array([1, 2, 3]);
    heap.HEAPU8.set(bytes, 8);
    let write: (...args: number[]) => number;
    const metadata = new Map<string, string>();
    const owned = new Set<number>();
    let next = 5;
    const create = () => {
      owned.add(++next);
      return next;
    };
    const release = vi.fn((id: number) => {
      expect(owned.delete(id)).toBe(true);
    });
    const mock = {
      ...heap,
      addFunction: vi.fn((fn: typeof write) => {
        write = fn;
        return 1;
      }),
      removeFunction: vi.fn(),
      _FPDF_SaveAsCopy: () => write(0, 8, bytes.length),
      _FPDF_LoadMemDocument: vi.fn((ptr: number, size: number, pass: number) => {
        expect(heap.HEAPU8.slice(ptr, ptr + size)).toEqual(bytes);
        expect(heap.utf8(pass)).toBe("fixture");
        return 2;
      }),
      _FPDF_CloseDocument: vi.fn(),
      _FPDF_LoadPage: vi.fn(() => 3),
      _FPDF_ClosePage: vi.fn(),
      _FPDFPage_CreateAnnot: vi.fn(() => 4),
      _FPDFPage_CloseAnnot: vi.fn(),
      _FPDFAnnot_SetRect: () => 1,
      _FPDFAnnot_SetColor: () => 1,
      _FPDFAnnot_AppendAttachmentPoints: () => 1,
      _FPDFAnnot_AddInkStroke: () => 1,
      _FPDF_DeviceToPage: () => 0,
      _FPDFAnnot_SetStringValue: (_annot: number, key: number, value: number) => {
        metadata.set(heap.utf8(key), heap.utf16(value));
        return 1;
      },
      _FPDFPageObj_CreateNewRect: create,
      _FPDFPageObj_CreateNewPath: create,
      _FPDFPath_LineTo: () => 1,
      _FPDFPath_SetDrawMode: () => 1,
      _FPDFPageObj_Destroy: release,
      _FPDFPageObj_NewTextObj: (_doc: number, font: number) => {
        expect(heap.utf8(font)).toBe(kind.type === "freeText" ? "Helvetica" : "Helvetica-Bold");
        return create();
      },
      _FPDFText_SetText: vi.fn((_obj: number, ptr: number) => {
        expect(heap.utf16(ptr)).toBe("Draft");
        return 1;
      }),
      _FPDFPageObj_SetFillColor: () => 1,
      _FPDFAnnot_AppendObject: (_annot: number, object: number) => {
        expect(owned.delete(object)).toBe(true);
        return 1;
      },
      _FPDFPage_GenerateContent: () => 1,
    };
    const run = () => {
      metadata.clear();
      return bakeAnnotationsAndSave(
        mock as unknown as PdfiumModule,
        1,
        [page],
        [{ ...annotation, kind }],
        { includeAnnotations: true },
        "fixture",
      );
    };
    const check = () => {
      expect(owned.size).toBe(0);
      expect(mock.removeFunction).toHaveBeenCalledTimes(mock.addFunction.mock.calls.length);
      expect(mock._FPDF_CloseDocument).toHaveBeenCalledTimes(
        mock._FPDF_LoadMemDocument.mock.calls.length,
      );
      expect(mock._FPDF_ClosePage).toHaveBeenCalledTimes(mock._FPDF_LoadPage.mock.calls.length);
      expect(mock._FPDFPage_CloseAnnot).toHaveBeenCalledTimes(
        mock._FPDFPage_CreateAnnot.mock.calls.length,
      );
    };
    expect(new Uint8Array(checkRecovery(heap, run, check))).toEqual(bytes);
    expect(metadata.get("NM")).toBe(annotation.id);
    expect(metadata.get("T")).toBe(annotation.author);
    if (kind.type !== "watermark") expect(release).toHaveBeenCalled();
    if (kind.type === "freeText") expect(metadata.get("DA")).toContain("/Helv 12 Tf");
    if (kind.type === "freeText" || kind.type === "watermark") {
      expect(metadata.get("Contents")).toBe("Draft");
      expect(mock._FPDFText_SetText).toHaveBeenCalled();
    }
  });

  it("unwinds widget name, form environment and annotation fields on every failed allocation", () => {
    const heap = mockHeap();
    const box = { left: 0, bottom: 0, right: 10, top: 10 };
    const mock = {
      ...heap,
      _FPDFPage_GetAnnotCount: () => 1,
      _FPDFPage_GetAnnot: vi.fn(() => 2),
      _FPDFAnnot_GetRect: (_annot: number, ptr: number) => {
        heap.HEAPF32.set([0, 0, 10, 10], ptr >> 2);
        return 1;
      },
      _FPDFAnnot_GetSubtype: () => 20,
      _FPDFAnnot_GetFormFieldName: (_form: number, _annot: number, ptr: number) => {
        if (ptr) heap.HEAPU8.set([65, 0, 0, 0], ptr);
        return 4;
      },
      _FPDFDOC_InitFormFillEnvironment: vi.fn(() => 3),
      _FPDFDOC_ExitFormFillEnvironment: vi.fn(),
      _FORM_OnAfterLoadPage: vi.fn(),
      _FORM_OnBeforeClosePage: vi.fn(),
      _FORM_SetFocusedAnnot: () => 1,
      _FORM_SelectAllText: () => 1,
      _FORM_ReplaceSelection: (_form: number, _page: number, ptr: number) => {
        expect(heap.utf16(ptr)).toBe("");
      },
      _FORM_ForceToKillFocus: () => 1,
      _FPDFAnnot_SetStringValue: (_annot: number, key: number, value: number) => {
        expect(heap.utf8(key)).not.toBe("");
        expect(heap.utf16(value)).toBe("");
        return 1;
      },
      _FPDFPage_CloseAnnot: vi.fn(),
      _FPDFPage_RemoveAnnot: () => 1,
    };
    const run = () => {
      const names = new Set<string>();
      const count = redactPageAnnotations(mock as unknown as PdfiumModule, 1, 1, [box], 16, names);
      return { count, names: [...names] };
    };
    const check = () => {
      expect(mock._FPDFPage_CloseAnnot).toHaveBeenCalledTimes(
        mock._FPDFPage_GetAnnot.mock.calls.length,
      );
      expect(mock._FPDFDOC_ExitFormFillEnvironment).toHaveBeenCalledTimes(
        mock._FPDFDOC_InitFormFillEnvironment.mock.calls.length,
      );
      expect(mock._FORM_OnBeforeClosePage).toHaveBeenCalledTimes(
        mock._FORM_OnAfterLoadPage.mock.calls.length,
      );
    };
    expect(checkRecovery(heap, run, check)).toEqual({ count: 1, names: ["A"] });
  });
});
// biome-ignore-end lint/style/useNamingConvention: Emscripten and PDFium ABI symbols
