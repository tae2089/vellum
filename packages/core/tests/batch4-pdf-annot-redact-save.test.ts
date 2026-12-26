import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import {
  remapStoreAnnotationsForDeletePage,
  remapStoreAnnotationsForMovePage,
} from "../src/worker/annotation-store-bridge.js";
import { injectOutlinesIntoPdf } from "../src/worker/pdf-outline-inject.js";
import { exportWithOptionalEncryption } from "../src/worker/pdf-worker-save.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import {
  normalizedPointToPdf,
  normalizedRectToPdfBox,
  pdfRectToNormalized,
} from "../src/worker/pdfium-coords.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { scrubRedactedFieldValues } from "../src/worker/pdfium-redaction-scrub.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";

function makeMinimalPdf(extra = ""): Uint8Array {
  const objects = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${extra}>>\nendobj\n`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const o of objects) {
    offsets.push(out.length);
    out += o;
  }
  const xrefOff = out.length;
  out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium & Rust Emscripten C ABI symbols
function makeFakePdfium(opts?: {
  onLoadMem?: (pass: string) => number;
  drawModes?: Array<{ fill: number; stroke: number }>;
  textObjects?: string[];
  clearedKeys?: string[];
  formCleared?: boolean[];
  savedBytes?: Uint8Array;
}): PdfiumModule {
  const mem = new Uint8Array(2 * 1024 * 1024);
  let nextPtr = 64;
  const view = () => ({
    HEAPU8: mem,
    HEAP32: new Int32Array(mem.buffer),
    HEAPF32: new Float32Array(mem.buffer),
    HEAPF64: new Float64Array(mem.buffer),
  });
  const saved = opts?.savedBytes ?? makeMinimalPdf();
  const callbacks = new Map<number, (...args: number[]) => number>();
  let nextFn = 1;
  const readCString = (ptr: number) => {
    let end = ptr;
    while (mem[end] !== 0) end++;
    return new TextDecoder().decode(mem.subarray(ptr, end));
  };
  const readUtf16 = (ptr: number) => {
    const units: number[] = [];
    for (let i = ptr; i + 1 < mem.length; i += 2) {
      const code = (mem[i] ?? 0) | ((mem[i + 1] ?? 0) << 8);
      if (code === 0) break;
      units.push(code);
    }
    return String.fromCharCode(...units);
  };
  const base = {
    ...view(),
    _malloc: (size: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + Math.max(8, size);
      return p;
    },
    _free: () => {},
    _FPDF_LoadMemDocument: (_buf: number, _len: number, passPtr: number) => {
      const pass = passPtr ? readCString(passPtr) : "";
      return opts?.onLoadMem ? opts.onLoadMem(pass) : 100;
    },
    _FPDF_CloseDocument: () => {},
    _FPDF_LoadPage: () => 200,
    _FPDF_ClosePage: () => {},
    _FPDFPage_Flatten: () => 1,
    _FPDFPage_GenerateContent: () => 1,
    _FPDFPage_InsertObject: () => {},
    _FPDFPage_CreateAnnot: () => 300,
    _FPDFPage_CloseAnnot: () => {},
    _FPDFAnnot_SetRect: () => 1,
    _FPDFAnnot_SetColor: () => 1,
    _FPDFAnnot_SetStringValue: (_annot: number, keyPtr: number) => {
      opts?.clearedKeys?.push(readCString(keyPtr));
      return 1;
    },
    _FPDFAnnot_AppendObject: () => 1,
    _FPDFPageObj_CreateNewRect: () => 400,
    _FPDFPageObj_CreateNewPath: () => 401,
    _FPDFPath_LineTo: () => 1,
    _FPDFPath_Close: () => 1,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPageObj_SetStrokeColor: () => 1,
    _FPDFPageObj_SetStrokeWidth: () => 1,
    _FPDFPath_SetDrawMode: (_obj: number, fill: number, stroke: number) => {
      opts?.drawModes?.push({ fill, stroke });
      return 1;
    },
    _FPDFPageObj_GetBounds: (_obj: number, ptr: number) => {
      new Float32Array(mem.buffer).set([0, 0, 73, 10], ptr >> 2);
      return 1;
    },
    _FPDFPageObj_NewTextObj: () => 402,
    _FPDFText_SetText: (_obj: number, textPtr: number) => {
      opts?.textObjects?.push(readUtf16(textPtr));
      return 1;
    },
    _FPDFPageObj_Transform: () => {},
    _FPDF_CreateNewDocument: () => 500,
    _FPDF_ImportPages: () => 1,
    _FPDFBookmark_GetFirstChild: () => 0,
    _FPDFPage_CountObjects: () => 0,
    _FPDFPage_GetAnnotCount: () => 1,
    _FPDFPage_GetAnnot: () => 301,
    _FPDFAnnot_GetSubtype: () => 20,
    _FPDFAnnot_GetRect: (_annot: number, rectPtr: number) => {
      new Float32Array(mem.buffer).set([10, 10, 100, 100], rectPtr >> 2);
      return 1;
    },
    _FPDFPage_RemoveAnnot: () => 1,
    _FPDFDOC_InitFormFillEnvironment: () => 600,
    _FPDFDOC_ExitFormFillEnvironment: () => {},
    _FORM_OnAfterLoadPage: () => {},
    _FORM_OnBeforeClosePage: () => {},
    _FORM_SetFocusedAnnot: () => 1,
    _FORM_SelectAllText: () => 1,
    _FORM_ReplaceSelection: () => {
      opts?.formCleared?.push(true);
    },
    _FORM_ForceToKillFocus: () => 1,
    _FPDF_PageToDevice: (
      _page: number,
      _sx: number,
      _sy: number,
      w: number,
      h: number,
      _rot: number,
      px: number,
      py: number,
      outX: number,
      outY: number,
    ) => {
      const i32 = new Int32Array(mem.buffer);
      // Simulate 90-degree CW rotation on 612x792 page.
      i32[outX >> 2] = Math.round((py / 792) * w);
      i32[outY >> 2] = Math.round((px / 612) * h);
      return 1;
    },
    _FPDF_DeviceToPage: (
      _page: number,
      _sx: number,
      _sy: number,
      w: number,
      h: number,
      _rot: number,
      dx: number,
      dy: number,
      outX: number,
      outY: number,
    ) => {
      const f64 = new Float64Array(mem.buffer);
      f64[outX >> 3] = (dy / h) * 612;
      f64[outY >> 3] = (dx / w) * 792;
      return 1;
    },
    _FPDF_SaveAsCopy: (_doc: number, fwPtr: number) => {
      const writeFnPtr = new Int32Array(mem.buffer)[(fwPtr >> 2) + 1];
      const fn = callbacks.get(writeFnPtr);
      if (fn) {
        const chunkPtr = base._malloc(saved.byteLength);
        mem.set(saved, chunkPtr);
        fn(fwPtr, chunkPtr, saved.byteLength);
      }
      return 1;
    },
    addFunction: (fn: (...args: number[]) => number) => {
      const id = nextFn++;
      callbacks.set(id, fn);
      return id;
    },
    removeFunction: (id: number) => {
      callbacks.delete(id);
    },
  };
  return base as unknown as PdfiumModule;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium & Rust Emscripten C ABI symbols

describe("Batch 4 regression tests (#291, #292, #293, #296, #302, #305, #308, #312)", () => {
  it("#291/#293: flattens shapes/text without opaque fill and skips unapplied redactions", () => {
    const drawModes: Array<{ fill: number; stroke: number }> = [];
    const textObjects: string[] = [];
    const pdfium = makeFakePdfium({ drawModes, textObjects });
    const pages = [{ pageIndex: 0, width: 612, height: 792, rotation: 0 as const }];
    const baseAnnot = {
      pageIndex: 0,
      rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
      color: { r: 255, g: 0, b: 0, a: 255 },
      author: "tester",
      createdAt: null,
    };
    const annotations: Annotation[] = [
      { ...baseAnnot, id: "r1", kind: { type: "rectangle", strokeWidth: 2, fill: null } },
      { ...baseAnnot, id: "n1", kind: { type: "note", contents: "Keep underlying text visible" } },
      { ...baseAnnot, id: "s1", kind: { type: "stamp", label: "APPROVED" } },
      { ...baseAnnot, id: "red1", kind: { type: "redact", overlayText: null, applied: false } },
    ];

    expect(() =>
      bakeAnnotationsAndSave(pdfium, 1, pages, annotations, {
        includeAnnotations: true,
        flatten: true,
      }),
    ).not.toThrow();

    // Every shape/note icon/stamp border must be stroked-only (fill === 0, stroke === 1).
    expect(drawModes.length).toBeGreaterThanOrEqual(3);
    expect(drawModes.every((m) => m.fill === 0 && m.stroke === 1)).toBe(true);
    // Note renders as a compact icon without printing full note body text (#558).
    expect(textObjects).toEqual(["APPROVED"]);
  });

  it("#292: passes password when reloading temporary PDF for annotation export", () => {
    const seenPasswords: string[] = [];
    const pdfium = makeFakePdfium({
      onLoadMem: (pass) => {
        seenPasswords.push(pass);
        return pass === "secret" ? 99 : 0;
      },
    });
    const pages = [{ pageIndex: 0, width: 612, height: 792, rotation: 0 as const }];
    bakeAnnotationsAndSave(pdfium, 1, pages, [], { includeAnnotations: true }, "secret");
    expect(seenPasswords).toEqual(["secret"]);
  });

  it("#296: delegates page delete/move remap to history-preserving Rust FFI", () => {
    const remapDelete = vi.fn(() => 1);
    const remapMove = vi.fn(() => 1);
    const clear = vi.fn(() => 1);
    // biome-ignore-start lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
    const core = {
      _vellum_rs_store_remap_delete_page: remapDelete,
      _vellum_rs_store_remap_move_page: remapMove,
      _vellum_rs_store_clear: clear,
    } as unknown as VellumCoreModule;
    // biome-ignore-end lint/style/useNamingConvention: External Rust Emscripten C ABI symbols

    remapStoreAnnotationsForDeletePage(core, 7, 0);
    remapStoreAnnotationsForMovePage(core, 7, 2, 0);
    expect(remapDelete).toHaveBeenCalledWith(7, 0);
    expect(remapMove).toHaveBeenCalledWith(7, 2, 0);
    expect(clear).not.toHaveBeenCalled();
  });

  it("#302/#305: maps PDF and normalized coordinates via PDFium device transforms", () => {
    const pdfium = makeFakePdfium();
    const norm = pdfRectToNormalized(pdfium, 200, 100, 200, 300, 400, {
      width: 612,
      height: 792,
    });
    expect(norm.left).toBeCloseTo(200 / 792, 3);
    expect(norm.top).toBeCloseTo(100 / 612, 3);

    const pt = normalizedPointToPdf(
      pdfium,
      200,
      { x: 0.25, y: 0.5 },
      {
        width: 612,
        height: 792,
      },
    );
    expect(pt.x).toBeCloseTo(306, 1);
    expect(pt.y).toBeCloseTo(198, 1);

    const box = normalizedRectToPdfBox(
      pdfium,
      200,
      { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
      { width: 612, height: 792 },
    );
    expect(box.right).toBeGreaterThan(box.left);
    expect(box.top).toBeGreaterThan(box.bottom);
  });

  it("#308: clears widget value through form fill env and clears /DV before removal", () => {
    const clearedKeys: string[] = [];
    const formCleared: boolean[] = [];
    const pdfium = makeFakePdfium({ clearedKeys, formCleared });
    const res = applyPdfRedactions(
      pdfium,
      1,
      [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
      [{ pageIndex: 0, rect: { x: 0, y: 0, width: 1, height: 1 } }],
    );
    expect(res.removedObjects).toBe(1);
    expect(formCleared).toEqual([true]);
    expect(clearedKeys).toContain("V");
    expect(clearedKeys).toContain("DV");

    const withParent = new TextEncoder().encode(
      [
        "%PDF-1.4",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj",
        "4 0 obj\n<< /FT /Tx /T (secret_parent) /V (SECRET123) /DV (DEFAULT_SECRET) >>\nendobj",
        "xref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000190 00000 n \n",
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n270\n%%EOF\n",
      ].join("\n"),
    );
    const scrubbed = new TextDecoder("latin1").decode(
      scrubRedactedFieldValues(withParent, new Set(["secret_parent"])),
    );
    expect(scrubbed).not.toContain("SECRET123");
    expect(scrubbed).not.toContain("DEFAULT_SECRET");
    expect(scrubbed).not.toContain("/V ");
    expect(scrubbed).not.toContain("/DV ");
  });

  it("#312: injects outlines cleanly and re-encrypts with preserved password path", () => {
    const plain = makeMinimalPdf();
    const withOutline = injectOutlinesIntoPdf(plain, [
      { title: "1장 소개", pageIndex: 0, children: [] },
    ]);
    const text = new TextDecoder("latin1").decode(withOutline);
    expect(text).toContain("/Outlines");
    expect(text).toContain("/Type /Outlines");
    expect(text).toContain("/Dest [3 0 R /Fit]");

    const encrypted = encryptPdfBytes(withOutline, { userPassword: "old" }).bytes;
    const seenPass: string[] = [];
    const pdfium = makeFakePdfium({
      savedBytes: withOutline,
      onLoadMem: (pass) => {
        seenPass.push(pass);
        return 123;
      },
    });
    const out = exportWithOptionalEncryption(
      pdfium,
      1,
      encrypted.buffer as ArrayBuffer,
      { encryption: { userPassword: "new" } },
      "old",
    );
    expect(seenPass).toEqual(["old"]);
    expect(new TextDecoder("latin1").decode(new Uint8Array(out))).toContain("/Encrypt");
  });
});
