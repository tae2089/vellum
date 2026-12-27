// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols and mocks
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { redactFormObject } from "../src/worker/pdfium-redaction-form.js";
import {
  createPageTextCache,
  createWorkBudget,
  type PartialRedactPdfiumModule,
  redactTextObjectPartially,
} from "../src/worker/pdfium-redaction-partial.js";
import {
  assertNoTextRemainsInBoxes,
  verifySavedRedactionBytes,
} from "../src/worker/pdfium-redaction-verify.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WASM_JS = path.resolve(TEST_DIR, "../assets/wasm/pdfium.js");
const WASM_BIN = path.resolve(TEST_DIR, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = fs.existsSync(WASM_JS) && fs.existsSync(WASM_BIN);

function buildPdf(objs: string[]): Uint8Array {
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const obj of objs) {
    offs.push(out.length);
    out += obj;
  }
  const xrefOff = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

let cachedPdfium: Promise<PdfiumModule> | null = null;
function loadPdfium(): Promise<PdfiumModule> {
  if (cachedPdfium) return cachedPdfium;
  cachedPdfium = (async () => {
    const req = createRequire(import.meta.url);
    const scriptText = fs.readFileSync(WASM_JS, "utf8");
    const wasmBinary = fs.readFileSync(WASM_BIN);
    return new Promise<PdfiumModule>((resolve, reject) => {
      const config: Record<string, unknown> = {
        wasmBinary,
        onRuntimeInitialized: () => {
          (config._FPDF_InitLibrary as () => void)();
          resolve(config as unknown as PdfiumModule);
        },
        onAbort: (r: unknown) => reject(new Error(`PDFium abort: ${String(r)}`)),
      };
      new Function("Module", "require", "__dirname", "__filename", scriptText)(
        config,
        req,
        path.dirname(WASM_JS),
        WASM_JS,
      );
    });
  })();
  return cachedPdfium;
}

function readPageChars(pdfium: PdfiumModule, doc: number, pageIndex = 0) {
  const page = pdfium._FPDF_LoadPage(doc, pageIndex);
  const tp = pdfium._FPDFText_LoadPage(page);
  const ptr = pdfium._malloc(48);
  const chars: Array<{ ch: string; left: number; right: number; bottom: number; top: number }> = [];
  try {
    const n = pdfium._FPDFText_CountChars(tp);
    for (let i = 0; i < n; i++) {
      const code = pdfium._FPDFText_GetUnicode(tp, i);
      pdfium._FPDFText_GetCharBox(tp, i, ptr, ptr + 8, ptr + 16, ptr + 24);
      const b = ptr >> 3;
      chars.push({
        ch: String.fromCharCode(code),
        left: pdfium.HEAPF64[b] ?? 0,
        right: pdfium.HEAPF64[b + 1] ?? 0,
        bottom: pdfium.HEAPF64[b + 2] ?? 0,
        top: pdfium.HEAPF64[b + 3] ?? 0,
      });
    }
    return { text: chars.map((c) => c.ch).join(""), chars };
  } finally {
    pdfium._free(ptr);
    pdfium._FPDFText_ClosePage(tp);
    pdfium._FPDF_ClosePage(page);
  }
}

function openDoc(pdfium: PdfiumModule, bytes: Uint8Array) {
  const ptr = pdfium._malloc(bytes.byteLength);
  pdfium.HEAPU8.set(bytes, ptr);
  const doc = pdfium._FPDF_LoadMemDocument(ptr, bytes.byteLength, 0);
  if (!doc) {
    pdfium._free(ptr);
    throw new Error("Failed to open synthetic PDF");
  }
  return {
    doc,
    close: () => {
      pdfium._FPDF_CloseDocument(doc);
      pdfium._free(ptr);
    },
  };
}

function createHeap(size = 256 * 1024) {
  const buf = new ArrayBuffer(size);
  let nextPtr = 64;
  return {
    HEAPU8: new Uint8Array(buf),
    HEAP32: new Int32Array(buf),
    HEAPF32: new Float32Array(buf),
    HEAPF64: new Float64Array(buf),
    _malloc: (bytes: number) => {
      const p = nextPtr;
      nextPtr += Math.max(8, Math.ceil(bytes / 8) * 8);
      return p;
    },
    _free: () => {},
  };
}

function createSyntheticTextPageMock(
  lines: Array<{ text: string; x: number; y: number; zeroHeight?: boolean }>,
) {
  const heap = createHeap();
  const fullChars: Array<{
    code: number;
    left: number;
    right: number;
    bottom: number;
    top: number;
  }> = [];
  const objMeta = new Map<
    number,
    { text: string; box: [number, number, number, number]; fontSize: number }
  >();
  const objIds: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const id = 1000 + i;
    objIds.push(id);
    const step = 10;
    const h = line.zeroHeight ? 0 : 12;
    for (let c = 0; c < line.text.length; c++) {
      const left = line.x + c * step;
      fullChars.push({
        code: line.text.charCodeAt(c),
        left,
        right: left + 8,
        bottom: line.y,
        top: line.y + h,
      });
    }
    objMeta.set(id, {
      text: line.text,
      box: [line.x, line.y, line.x + line.text.length * step, line.y + Math.max(h, 12)],
      fontSize: 12,
    });
  }
  const countChars = vi.fn(() => fullChars.length);
  const getUnicode = vi.fn((_tp: number, idx: number) => fullChars[idx]?.code ?? 0);
  const setText = vi.fn((_obj: number, _ptr: number) => 1);
  const removeObj = vi.fn(() => 1);
  const destroyObj = vi.fn();
  const insertObj = vi.fn();
  const generateContent = vi.fn(() => 1);

  const pdfium = {
    ...heap,
    _FPDF_LoadPage: () => 50,
    _FPDF_ClosePage: () => {},
    _FPDFText_LoadPage: () => 60,
    _FPDFText_ClosePage: () => {},
    _FPDFText_CountChars: countChars,
    _FPDFText_GetUnicode: getUnicode,
    _FPDFText_GetFontSize: (_tp: number, idx: number) => (fullChars[idx] ? 12 : 0),
    _FPDFText_GetCharBox: (
      _tp: number,
      idx: number,
      l: number,
      r: number,
      b: number,
      t: number,
    ) => {
      const ch = fullChars[idx];
      if (!ch) return 0;
      heap.HEAPF64[l >> 3] = ch.left;
      heap.HEAPF64[r >> 3] = ch.right;
      heap.HEAPF64[b >> 3] = ch.bottom;
      heap.HEAPF64[t >> 3] = ch.top;
      return 1;
    },
    _FPDFPage_CountObjects: () => objIds.length,
    _FPDFPage_GetObject: (_p: number, idx: number) => objIds[idx] ?? 0,
    _FPDFPageObj_GetType: () => 1,
    _FPDFPageObj_GetBounds: (obj: number, l: number, b: number, r: number, t: number) => {
      const m = objMeta.get(obj);
      if (!m) return 0;
      heap.HEAPF32[l >> 2] = m.box[0];
      heap.HEAPF32[b >> 2] = m.box[1];
      heap.HEAPF32[r >> 2] = m.box[2];
      heap.HEAPF32[t >> 2] = m.box[3];
      return 1;
    },
    _FPDFTextObj_GetText: (obj: number, _tp: number, buf: number, len: number) => {
      const text = objMeta.get(obj)?.text ?? "";
      const bytes = (text.length + 1) * 2;
      if (!len) return bytes;
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        heap.HEAPU8[buf + i * 2] = code & 0xff;
        heap.HEAPU8[buf + i * 2 + 1] = (code >> 8) & 0xff;
      }
      heap.HEAPU8[buf + text.length * 2] = 0;
      heap.HEAPU8[buf + text.length * 2 + 1] = 0;
      return bytes;
    },
    _FPDFText_SetText: setText,
    _FPDFPage_RemoveObject: removeObj,
    _FPDFPageObj_Destroy: destroyObj,
    _FPDFPageObj_CreateNewRect: () => 999,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPath_SetDrawMode: () => 1,
    _FPDFPage_InsertObject: insertObj,
    _FPDFPage_GenerateContent: generateContent,
  } as unknown as PartialRedactPdfiumModule;

  return {
    pdfium,
    objIds,
    countChars,
    getUnicode,
    setText,
    removeObj,
    destroyObj,
    insertObj,
    generateContent,
  };
}

describe("Phase 95-3 #1722: single-read page text cache & deterministic work budget", () => {
  it("reads page text once across many objects and re-reads only after invalidate()", () => {
    const lines = Array.from({ length: 12 }, (_, i) => ({
      text: `ROW-${String(i).padStart(2, "0")} KEEP`,
      x: 10,
      y: 20 + i * 20,
    }));
    const mock = createSyntheticTextPageMock(lines);
    const budget = createWorkBudget();
    const charBoxPtr = mock.pdfium._malloc(48);
    const cache = createPageTextCache(mock.pdfium, 60, charBoxPtr, { budget });

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) throw new Error("missing line");
      const hit = cache.findObjTextStart(line.text, {
        left: 10,
        bottom: 20 + i * 20,
        right: 120,
        top: 32 + i * 20,
      });
      expect(hit).toBe(i * line.text.length);
    }
    expect(budget.textReads).toBe(1);
    expect(mock.countChars).toHaveBeenCalledTimes(1);
    expect(budget.invalidations).toBe(0);

    // Trigger explicit invalidation simulating mutated page content
    cache.invalidate();
    expect(cache.getVersion()).toBe(1);
    const reRead = cache.findObjTextStart(lines[0]?.text ?? "", {
      left: 10,
      bottom: 20,
      right: 120,
      top: 32,
    });
    expect(reRead).toBe(0);
    expect(budget.textReads).toBe(2);
    expect(budget.invalidations).toBe(1);
    expect(mock.countChars).toHaveBeenCalledTimes(2);
  });

  it("throws VellumError without mutating document when work budget is exceeded", () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({
      text: `SECRET-${i} KEEP`,
      x: 10,
      y: 20 + i * 20,
    }));
    const mock = createSyntheticTextPageMock(lines);
    // Enough for initial load only, not enough for inspecting all intersecting objects
    expect(() =>
      applyPdfRedactions(
        mock.pdfium,
        1,
        [{ pageIndex: 0, width: 400, height: 500, rotation: 0 }],
        [{ pageIndex: 0, rect: { x: 0.0, y: 0.0, width: 0.15, height: 1.0 } }],
        undefined,
        undefined,
        undefined,
        { maxWorkItems: 50 },
      ),
    ).toThrow(VellumError);

    expect(mock.setText).not.toHaveBeenCalled();
    expect(mock.removeObj).not.toHaveBeenCalled();
    expect(mock.destroyObj).not.toHaveBeenCalled();
    expect(mock.insertObj).not.toHaveBeenCalled();
    expect(mock.generateContent).not.toHaveBeenCalled();
  });

  it("scales work deterministically (~2x work for 2x text objects) on repeated identical lines", () => {
    const measure = (count: number) => {
      const lines = Array.from({ length: count }, (_, i) => ({
        text: "SECRET KEEP",
        x: 10,
        y: 20 + i * 20,
      }));
      const mock = createSyntheticTextPageMock(lines);
      const budget = createWorkBudget(500_000);
      const ptr = mock.pdfium._malloc(48);
      const cache = createPageTextCache(mock.pdfium, 60, ptr, { budget });
      for (let i = 0; i < count; i++) {
        const hit = cache.findObjTextStart("SECRET KEEP", {
          left: 10,
          bottom: 20 + i * 20,
          right: 120,
          top: 32 + i * 20,
        });
        expect(hit).toBe(i * "SECRET KEEP".length);
      }
      expect(budget.textReads).toBe(1);
      return budget.workItems;
    };

    const w80 = measure(80);
    const w160 = measure(160);
    const ratio = w160 / w80;
    expect(ratio).toBeGreaterThan(1.7);
    expect(ratio).toBeLessThan(2.3);
  });

  it("preserves repeated-text targeting and Korean partial redaction (including zero-height boxes)", () => {
    const repeated = Array.from({ length: 10 }, (_, i) => ({
      text: "SECRET-01",
      x: 10,
      y: 20 + i * 24,
    }));
    const rMock = createSyntheticTextPageMock(repeated);
    const written = new Map<number, string>();
    rMock.pdfium._FPDFText_SetText = (obj: number, ptr: number) => {
      let s = "";
      for (let i = 0; i < 64; i++) {
        const c =
          (rMock.pdfium.HEAPU8[ptr + i * 2] ?? 0) |
          ((rMock.pdfium.HEAPU8[ptr + i * 2 + 1] ?? 0) << 8);
        if (c === 0) break;
        s += String.fromCharCode(c);
      }
      written.set(obj, s);
      return 1;
    };
    const rCache = createPageTextCache(rMock.pdfium, 60, rMock.pdfium._malloc(48));
    // Target only occurrence #5 (y=140..152), masking only "SECRET" (x=10..68)
    const targetObjId = rMock.objIds[5] ?? 0;
    const outcome = redactTextObjectPartially(
      rMock.pdfium,
      60,
      targetObjId,
      { left: 10, bottom: 140, right: 100, top: 152 },
      [{ left: 8, bottom: 138, right: 69, top: 154 }],
      0,
      0,
      { textCache: rCache },
    );
    expect(outcome).toBe("redacted");
    expect(written.get(targetObjId)).toBe("      -01");
    expect(written.size).toBe(1);

    // Korean text with zero-height unembedded CJK char boxes
    const kMock = createSyntheticTextPageMock([
      { text: "비밀번호 홍길동", x: 10, y: 100, zeroHeight: true },
    ]);
    let koMasked = "";
    kMock.pdfium._FPDFText_SetText = (_obj: number, ptr: number) => {
      for (let i = 0; i < 64; i++) {
        const c =
          (kMock.pdfium.HEAPU8[ptr + i * 2] ?? 0) |
          ((kMock.pdfium.HEAPU8[ptr + i * 2 + 1] ?? 0) << 8);
        if (c === 0) break;
        koMasked += String.fromCharCode(c);
      }
      return 1;
    };
    const koRes = redactTextObjectPartially(
      kMock.pdfium,
      60,
      kMock.objIds[0] ?? 0,
      { left: 10, bottom: 96, right: 90, top: 112 },
      [{ left: 8, bottom: 96, right: 49, top: 112 }],
    );
    expect(koRes).toBe("redacted");
    expect(koMasked).toBe("     홍길동");
  });
});

describe("Phase 95-3 #1156 & #1336: unit fail-closed checks", () => {
  it("fails closed with explicit full-line guidance when Form XObject partial split is unsupported", () => {
    const mock = createSyntheticTextPageMock([{ text: "SECRET rest of sentence", x: 10, y: 100 }]);
    const textChild = mock.objIds[0] ?? 0;
    const formObj = 500;
    const pdfium = {
      ...mock.pdfium,
      _FPDFPageObj_GetType: (o: number) => (o === formObj ? 5 : 1),
      _FPDFFormObj_CountObjects: (o: number) => (o === formObj ? 1 : 0),
      _FPDFFormObj_GetObject: (o: number, i: number) => (o === formObj && i === 0 ? textChild : 0),
      _FPDFFormObj_RemoveObject: () => 1,
      _FPDFPageObj_GetClipPath: () => 77,
      _FPDFClipPath_CountPaths: () => 1,
    } as unknown as PdfiumModule;

    expect(() =>
      redactFormObject(
        pdfium,
        50,
        formObj,
        [{ left: 8, bottom: 96, right: 69, top: 116 }],
        pdfium._malloc(16),
        0,
        60,
      ),
    ).toThrow(/mask the full line/i);
  });

  it("assertNoTextRemainsInBoxes fails closed when textPage cannot load or char box is unreadable", () => {
    const heap = createHeap();
    const failLoad = {
      ...heap,
      _FPDFText_LoadPage: () => 0,
      _FPDFText_CountChars: () => 0,
      _FPDFText_GetUnicode: () => 0,
      _FPDFText_GetCharBox: () => 0,
    } as unknown as PdfiumModule;
    expect(() =>
      assertNoTextRemainsInBoxes(failLoad, 1, [{ left: 0, bottom: 0, right: 20, top: 20 }], 0),
    ).toThrow(/unable to inspect text/i);

    const failBox = {
      ...heap,
      _FPDFText_LoadPage: () => 10,
      _FPDFText_ClosePage: () => {},
      _FPDFText_CountChars: () => 1,
      _FPDFText_GetUnicode: () => 65,
      _FPDFText_GetCharBox: () => 0,
    } as unknown as PdfiumModule;
    expect(() =>
      assertNoTextRemainsInBoxes(failBox, 1, [{ left: 0, bottom: 0, right: 20, top: 20 }], 0),
    ).toThrow(/unreadable character bounds/i);
  });

  it("verifySavedRedactionBytes fails closed on empty/corrupt bytes or missing APIs", () => {
    const heap = createHeap();
    expect(() =>
      verifySavedRedactionBytes(heap as unknown as PdfiumModule, new Uint8Array(0), [
        {
          pageIndex: 0,
          boxes: [{ left: 0, bottom: 0, right: 10, top: 10 }],
          preOutsideChars: 0,
          preOutsideGraphics: 0,
          strictPreservation: false,
        },
      ]),
    ).toThrow(/unavailable|empty/i);

    expect(() =>
      applyPdfRedactions(
        {
          ...heap,
          _FPDF_LoadPage: () => 55,
          _FPDF_ClosePage: () => {},
          _FPDFPage_CountObjects: () => 0,
          _FPDFPageObj_CreateNewRect: () => 1,
          _FPDFPageObj_SetFillColor: () => 1,
          _FPDFPath_SetDrawMode: () => 1,
          _FPDFPage_InsertObject: () => {},
          _FPDFPage_GenerateContent: () => 1,
          _FPDFPage_GetAnnotCount: () => 0,
          _FPDFPage_GetAnnot: () => 0,
          _FPDFAnnot_GetRect: () => 0,
        } as unknown as PdfiumModule,
        1,
        [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
        [{ pageIndex: 0, rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } }],
        undefined,
        undefined,
        undefined,
        { verifySaved: true },
      ),
    ).toThrow(/save\/reopen APIs are unavailable/i);
  });
});

describe.skipIf(!hasPdfiumWasm)("Phase 95-3 real PDFium WASM end-to-end regressions", () => {
  it("#1156 parity: partial-line redaction inside Form XObject matches page-content position", async () => {
    const pdfium = await loadPdfium();
    const line = "BT /F1 12 Tf 20 100 Td (SECRET and the rest of the sentence) Tj ET";
    const pagePdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
      `5 0 obj\n<< /Length ${line.length} >>\nstream\n${line}\nendstream\nendobj\n`,
    ]);
    const formPage = "/Fm1 Do";
    const formPdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /XObject << /Fm1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
      `4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 400 200] /Resources << /Font << /F1 6 0 R >> >> /Length ${line.length} >>\nstream\n${line}\nendstream\nendobj\n`,
      `5 0 obj\n<< /Length ${formPage.length} >>\nstream\n${formPage}\nendstream\nendobj\n`,
      "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]);

    // Mask only SECRET (x=18..70, y=96..114 on 400x200 page)
    const region = {
      pageIndex: 0,
      rect: { x: 18 / 400, y: (200 - 114) / 200, width: 52 / 400, height: 18 / 200 },
    };

    const run = (bytes: Uint8Array) => {
      const h = openDoc(pdfium, bytes);
      try {
        applyPdfRedactions(
          pdfium,
          h.doc,
          [{ pageIndex: 0, width: 400, height: 200, rotation: 0 }],
          [region],
        );
        const saved = new Uint8Array(savePdfDocument(pdfium, h.doc));
        const reopened = openDoc(pdfium, saved);
        try {
          return readPageChars(pdfium, reopened.doc, 0);
        } finally {
          reopened.close();
        }
      } finally {
        h.close();
      }
    };

    const pageResult = run(pagePdf);
    const formResult = run(formPdf);
    expect(pageResult.text).toBe("and the rest of the sentence");
    expect(formResult.text).toBe("and the rest of the sentence");
    expect(formResult.chars.length).toBe(pageResult.chars.length);
    for (let i = 0; i < pageResult.chars.length; i++) {
      expect(formResult.chars[i]?.left).toBeCloseTo(pageResult.chars[i]?.left ?? Number.NaN, 0);
      expect(formResult.chars[i]?.bottom).toBeCloseTo(pageResult.chars[i]?.bottom ?? Number.NaN, 0);
    }
  });

  it("#1156 & #1336: nested Form XObject with q..cm..Q transform + outside text/graphics survives saved verification", async () => {
    const pdfium = await loadPdfium();
    const inner = "BT /F1 12 Tf 10 20 Td (SECRET and keep this tail) Tj ET";
    const outer =
      "0 0.6 0 rg 10 150 40 30 re f BT /F1 12 Tf 10 130 Td (OUTSIDE) Tj ET q 1 0 0 1 10 20 cm /Fm2 Do Q";
    const pageStream = "q 1 0 0 1 20 10 cm /Fm1 Do Q";
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 260] /Resources << /XObject << /Fm1 4 0 R >> >> /Contents 6 0 R >>\nendobj\n",
      `4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 400 260] /Resources << /Font << /F1 7 0 R >> /XObject << /Fm2 5 0 R >> >> /Length ${outer.length} >>\nstream\n${outer}\nendstream\nendobj\n`,
      `5 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 400 260] /Matrix [1.5 0 0 1.5 0 0] /Resources << /Font << /F1 7 0 R >> >> /Length ${inner.length} >>\nstream\n${inner}\nendstream\nendobj\n`,
      `6 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream\nendobj\n`,
      "7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]);

    // Compute exact page-space box of SECRET before redacting
    const pre = openDoc(pdfium, pdf);
    let secretBox = { left: 0, bottom: 0, right: 0, top: 0 };
    let tailStartBefore = 0;
    try {
      const info = readPageChars(pdfium, pre.doc, 0);
      const sIdx = info.text.indexOf("SECRET");
      const aIdx = info.text.indexOf("and keep this tail");
      expect(sIdx).toBeGreaterThanOrEqual(0);
      expect(aIdx).toBeGreaterThan(sIdx);
      const sStart = info.chars[sIdx];
      const sEnd = info.chars[sIdx + 5];
      const aStart = info.chars[aIdx];
      if (!sStart || !sEnd || !aStart) throw new Error("missing char metrics");
      secretBox = {
        left: sStart.left - 2,
        right: sEnd.right + 2,
        bottom: sStart.bottom - 2,
        top: sStart.top + 2,
      };
      tailStartBefore = aStart.left;
    } finally {
      pre.close();
    }

    // Also verify raw unredacted bytes fail verifySavedRedactionBytes (#1336)
    expect(() =>
      verifySavedRedactionBytes(pdfium, pdf, [
        {
          pageIndex: 0,
          boxes: [secretBox],
          preOutsideChars: 10,
          preOutsideGraphics: 1,
          strictPreservation: true,
        },
      ]),
    ).toThrow(/text remained inside masked region/i);

    const h = openDoc(pdfium, pdf);
    try {
      const region = {
        pageIndex: 0,
        rect: {
          x: secretBox.left / 400,
          y: (260 - secretBox.top) / 260,
          width: (secretBox.right - secretBox.left) / 400,
          height: (secretBox.top - secretBox.bottom) / 260,
        },
      };
      const res = applyPdfRedactions(
        pdfium,
        h.doc,
        [{ pageIndex: 0, width: 400, height: 260, rotation: 0 }],
        [region],
      );
      expect(res.pagesModified).toBe(1);

      const saved = new Uint8Array(savePdfDocument(pdfium, h.doc));
      const reopened = openDoc(pdfium, saved);
      try {
        const after = readPageChars(pdfium, reopened.doc, 0);
        expect(after.text).not.toContain("SECRET");
        expect(after.text).toContain("OUTSIDE");
        expect(after.text).toContain("and keep this tail");
        const tailIdx = after.text.indexOf("and keep this tail");
        expect(after.chars[tailIdx]?.left).toBeCloseTo(tailStartBefore, 0);

        // Verify saved bytes explicitly pass strict re-verification
        verifySavedRedactionBytes(pdfium, saved, [
          {
            pageIndex: 0,
            boxes: [secretBox],
            preOutsideChars: 21,
            preOutsideGraphics: 1,
            strictPreservation: true,
          },
        ]);

        // Verify strict preservation fails if expected outside graphics is higher than actual
        expect(() =>
          verifySavedRedactionBytes(pdfium, saved, [
            {
              pageIndex: 0,
              boxes: [secretBox],
              preOutsideChars: 21,
              preOutsideGraphics: 5,
              strictPreservation: true,
            },
          ]),
        ).toThrow(/unmasked graphics lost/i);
      } finally {
        reopened.close();
      }
    } finally {
      h.close();
    }
  });

  it("#1156: clipped Form XObject fails closed for partial start-line mask, succeeds for full-line mask", async () => {
    const pdfium = await loadPdfium();
    const formStream = "BT /F1 12 Tf 20 100 Td (SECRET and the rest of the sentence) Tj ET";
    // Clip at x=200 (< line end ~220) so PDFium retains an active clip path on the Form XObject.
    const pageStream = "q 0 0 200 150 re W n /Fm1 Do Q";
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /XObject << /Fm1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
      `4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 400 200] /Resources << /Font << /F1 6 0 R >> >> /Length ${formStream.length} >>\nstream\n${formStream}\nendstream\nendobj\n`,
      `5 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream\nendobj\n`,
      "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]);

    const h1 = openDoc(pdfium, pdf);
    try {
      expect(() =>
        applyPdfRedactions(
          pdfium,
          h1.doc,
          [{ pageIndex: 0, width: 400, height: 200, rotation: 0 }],
          [
            {
              pageIndex: 0,
              rect: { x: 18 / 400, y: (200 - 114) / 200, width: 52 / 400, height: 18 / 200 },
            },
          ],
        ),
      ).toThrow(/mask the full line/i);
    } finally {
      h1.close();
    }

    const h2 = openDoc(pdfium, pdf);
    try {
      const res = applyPdfRedactions(
        pdfium,
        h2.doc,
        [{ pageIndex: 0, width: 400, height: 200, rotation: 0 }],
        [
          {
            pageIndex: 0,
            rect: { x: 10 / 400, y: (200 - 120) / 200, width: 240 / 400, height: 30 / 200 },
          },
        ],
      );
      expect(res.pagesModified).toBe(1);
    } finally {
      h2.close();
    }
  });

  it("#1336: repaired clipped Form XObject (#878) leaks zero text in saved bytes and preserves clip & z-order", async () => {
    const pdfium = await loadPdfium();
    const formStream = "0 0 1 rg 0 0 200 200 re f BT /F1 12 Tf 10 150 Td (SECRET) Tj ET";
    const pageStream = "q 0 0 100 200 re W n /Fm1 Do Q 1 0 0 rg 20 20 50 50 re f";
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Fm1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
      `4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /Font << /F1 6 0 R >> >> /Length ${formStream.length} >>\nstream\n${formStream}\nendstream\nendobj\n`,
      `5 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream\nendobj\n`,
      "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]);

    const h = openDoc(pdfium, pdf);
    try {
      applyPdfRedactions(
        pdfium,
        h.doc,
        [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
        [{ pageIndex: 0, rect: { x: 0.02, y: 0.15, width: 0.45, height: 0.15 } }],
      );
      const saved = new Uint8Array(savePdfDocument(pdfium, h.doc));
      const reopened = openDoc(pdfium, saved);
      try {
        const after = readPageChars(pdfium, reopened.doc, 0);
        expect(after.text.trim()).toBe("");
        const page = pdfium._FPDF_LoadPage(reopened.doc, 0);
        const buf = pdfium._malloc(200 * 200 * 4);
        const bmp = pdfium._FPDFBitmap_CreateEx(200, 200, 4, buf, 200 * 4);
        try {
          pdfium._FPDFBitmap_FillRect(bmp, 0, 0, 200, 200, 0xffffffff);
          pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, 200, 200, 0, 0);
          const px = (x: number, y: number) => {
            const idx = buf + (y * 200 + x) * 4;
            return {
              b: pdfium.HEAPU8[idx] ?? 0,
              g: pdfium.HEAPU8[idx + 1] ?? 0,
              r: pdfium.HEAPU8[idx + 2] ?? 0,
            };
          };
          const clippedOut = px(150, 100);
          const fgRed = px(45, 155);
          expect(clippedOut.r).toBeGreaterThan(240);
          expect(clippedOut.g).toBeGreaterThan(240);
          expect(clippedOut.b).toBeGreaterThan(240);
          expect(fgRed.r).toBeGreaterThan(200);
          expect(fgRed.b).toBeLessThan(40);
        } finally {
          pdfium._FPDFBitmap_Destroy(bmp);
          pdfium._free(buf);
          pdfium._FPDF_ClosePage(page);
        }
      } finally {
        reopened.close();
      }
    } finally {
      h.close();
    }
  });
});
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols and mocks
