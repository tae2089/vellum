// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI mock symbols
import { describe, expect, it } from "vitest";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { exportWithOptionalEncryption } from "../src/worker/pdf-worker-save.js";
import { FPDF_REMOVE_SECURITY } from "../src/worker/pdfium-page-ops.js";
import {
  assertNoTextRemainsInBoxes,
  multiplyMatrices,
  redactFormObject,
  transformPdfBox,
} from "../src/worker/pdfium-redaction-form.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function createHeapMock(byteLength = 65536) {
  const buf = new ArrayBuffer(byteLength);
  let nextPtr = 64;
  return {
    HEAPU8: new Uint8Array(buf),
    HEAP32: new Int32Array(buf),
    HEAPF32: new Float32Array(buf),
    HEAPF64: new Float64Array(buf),
    _malloc: (size: number) => {
      const ptr = nextPtr;
      nextPtr += Math.max(8, Math.ceil(size / 8) * 8);
      return ptr;
    },
    _free: () => {},
  };
}

describe("Batch 8b #572: Form XObject redaction & text leak guard", () => {
  it("composes affine matrices and transforms bounding boxes accurately", () => {
    const scale = [0.5, 0, 0, 0.5, 0, 0] as const;
    const translate = [1, 0, 0, 1, 100, 200] as const;
    const composed = multiplyMatrices([...translate], [...scale]);
    expect(composed).toEqual([0.5, 0, 0, 0.5, 100, 200]);

    const box = transformPdfBox({ left: 10, bottom: 20, right: 50, top: 40 }, composed);
    expect(box).toEqual({ left: 105, bottom: 210, right: 125, top: 220 });
  });

  it("hoists surviving leaf children and removes form wrapper without mutating shared stream", () => {
    const heap = createHeapMock();
    const formHandle = 100;
    const secretChild = 201;
    const keepChild = 202;
    const nestedForm = 300;
    const nestedSecret = 301;

    const children = new Map<number, number[]>([
      [formHandle, [secretChild, keepChild, nestedForm]],
      [nestedForm, [nestedSecret]],
    ]);
    const matrices = new Map<number, [number, number, number, number, number, number]>([
      [formHandle, [1, 0, 0, 1, 100, 200]],
      [secretChild, [1, 0, 0, 1, 0, 0]],
      [keepChild, [1, 0, 0, 1, 5, 10]],
      [nestedForm, [2, 0, 0, 2, 10, 20]],
      [nestedSecret, [1, 0, 0, 1, 0, 0]],
    ]);
    const localBounds = new Map<number, [number, number, number, number]>([
      [secretChild, [0, 0, 20, 10]],
      [keepChild, [0, 300, 40, 310]],
      [nestedSecret, [0, 0, 10, 5]],
    ]);

    const insertedOnPage: number[] = [];
    const removedFromPage: number[] = [];
    const destroyed: number[] = [];
    const updatedMatrices = new Map<number, number[]>();

    const pdfium = {
      ...heap,
      _FPDFFormObj_CountObjects: (h: number) => children.get(h)?.length ?? 0,
      _FPDFFormObj_GetObject: (h: number, i: number) => children.get(h)?.[i] ?? 0,
      _FPDFFormObj_RemoveObject: (h: number, child: number) => {
        const list = children.get(h);
        if (!list) return 0;
        const idx = list.indexOf(child);
        if (idx === -1) return 0;
        list.splice(idx, 1);
        return 1;
      },
      _FPDFPageObj_GetType: (h: number) => (h === formHandle || h === nestedForm ? 5 : 1),
      _FPDFPageObj_GetMatrix: (h: number, ptr: number) => {
        const m = matrices.get(h);
        if (!m) return 0;
        heap.HEAPF32.set(m, ptr >> 2);
        return 1;
      },
      _FPDFPageObj_SetMatrix: (h: number, ptr: number) => {
        const b = ptr >> 2;
        updatedMatrices.set(h, Array.from(heap.HEAPF32.subarray(b, b + 6)));
        return 1;
      },
      _FPDFPageObj_GetBounds: (h: number, l: number, b: number, r: number, t: number) => {
        const rect = localBounds.get(h);
        if (!rect) return 0;
        heap.HEAPF32[l >> 2] = rect[0];
        heap.HEAPF32[b >> 2] = rect[1];
        heap.HEAPF32[r >> 2] = rect[2];
        heap.HEAPF32[t >> 2] = rect[3];
        return 1;
      },
      _FPDFPage_InsertObject: (_page: number, obj: number) => {
        insertedOnPage.push(obj);
      },
      _FPDFPage_RemoveObject: (_page: number, obj: number) => {
        removedFromPage.push(obj);
        return 1;
      },
      _FPDFPageObj_Destroy: (obj: number) => {
        destroyed.push(obj);
      },
    } as unknown as PdfiumModule;

    const boundsPtr = heap._malloc(16);
    // Target box hits secretChild (100..120, 200..210) and nestedSecret (110..130, 220..230),
    // while keepChild (100..140, 500..510) must survive and be hoisted to the page.
    const res = redactFormObject(
      pdfium,
      1,
      formHandle,
      [{ left: 95, bottom: 195, right: 135, top: 235 }],
      boundsPtr,
    );
    expect(res).toEqual({ handled: true, removed: 2 });
    expect(insertedOnPage).toEqual([keepChild]);
    expect(updatedMatrices.get(keepChild)).toEqual([1, 0, 0, 1, 105, 210]);
    expect(removedFromPage).toEqual([formHandle]);
    expect(destroyed).toEqual([formHandle]);
  });

  it("throws PAGE_OPERATION_FAILED if non-whitespace text remains inside redaction box", () => {
    const heap = createHeapMock();
    const chars = [
      { code: 32, box: [15, 25, 15, 25] }, // space inside box: allowed
      { code: 83, box: [10, 20, 10, 20] }, // 'S' center (15,15) inside box: MUST throw
    ];
    const pdfium = {
      ...heap,
      _FPDFText_LoadPage: () => 50,
      _FPDFText_ClosePage: () => {},
      _FPDFText_CountChars: () => chars.length,
      _FPDFText_GetUnicode: (_tp: number, i: number) => chars[i]?.code ?? 0,
      _FPDFText_GetCharBox: (
        _tp: number,
        i: number,
        l: number,
        r: number,
        b: number,
        t: number,
      ) => {
        const rect = chars[i]?.box;
        if (!rect) return 0;
        heap.HEAPF64[l >> 3] = rect[0];
        heap.HEAPF64[r >> 3] = rect[1];
        heap.HEAPF64[b >> 3] = rect[2];
        heap.HEAPF64[t >> 3] = rect[3];
        return 1;
      },
    } as unknown as PdfiumModule;

    expect(() =>
      assertNoTextRemainsInBoxes(pdfium, 1, [{ left: 0, bottom: 0, right: 30, top: 30 }], 0),
    ).toThrow(/Redaction verification failed/);

    expect(() =>
      assertNoTextRemainsInBoxes(pdfium, 1, [{ left: 50, bottom: 50, right: 80, top: 80 }], 0),
    ).not.toThrow();
  });
});

describe("Batch 8b #605: Encrypted PDF password-change metadata preservation", () => {
  const richPdf = encodeRawLatin1(
    [
      "%PDF-1.7",
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [] >> /Names << /EmbeddedFiles << /Names [] >> >> /AcroForm << /Fields [] >> /PageLabels << /Nums [0 << /S /r >>] >> >>\nendobj",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj",
      "xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000180 00000 n \n0000000237 00000 n \n",
      "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n310\n%%EOF\n",
    ].join("\n"),
  );

  function makeSaveMock(savedBytes: Uint8Array) {
    const heap = createHeapMock(Math.max(65536, savedBytes.byteLength * 4));
    const saveFlags: number[] = [];
    const callbacks = new Map<number, (...args: number[]) => number>();
    let cbId = 10;
    const pdfium = {
      ...heap,
      addFunction: (fn: (...args: number[]) => number) => {
        const id = cbId++;
        callbacks.set(id, fn);
        return id;
      },
      removeFunction: (id: number) => callbacks.delete(id),
      _FPDF_LoadMemDocument: () => 2,
      _FPDF_CloseDocument: () => {},
      _FPDF_CreateNewDocument: () => 3,
      _FPDF_ImportPages: () => 1,
      _FPDFBookmark_GetFirstChild: () => 0,
      _FPDF_SaveAsCopy: (_doc: number, structPtr: number, flags: number) => {
        saveFlags.push(flags);
        const cbPtr = heap.HEAP32[(structPtr >> 2) + 1];
        const cb = callbacks.get(cbPtr);
        const outPtr = heap._malloc(savedBytes.byteLength);
        heap.HEAPU8.set(savedBytes, outPtr);
        cb?.(structPtr, outPtr, savedBytes.byteLength);
        return 1;
      },
    } as unknown as PdfiumModule;
    return { pdfium, saveFlags };
  }

  it("uses FPDF_REMOVE_SECURITY (3) directly and preserves layers/attachments/forms/page labels", () => {
    const encrypted = encryptPdfBytes(richPdf, { userPassword: "old" }).bytes;
    const { pdfium, saveFlags } = makeSaveMock(richPdf);
    const out = exportWithOptionalEncryption(
      pdfium,
      1,
      encrypted.buffer as ArrayBuffer,
      { encryption: { userPassword: "new" } },
      "old",
    );
    expect(saveFlags).toEqual([FPDF_REMOVE_SECURITY]);
    expect(FPDF_REMOVE_SECURITY).toBe(3);

    const outText = new TextDecoder("latin1").decode(new Uint8Array(out));
    expect(outText).toContain("/Encrypt");
    expect(outText).toContain("/OCProperties");
    expect(outText).toContain("/EmbeddedFiles");
    expect(outText).toContain("/AcroForm");
    expect(outText).toContain("/PageLabels");
  });

  it("fails closed instead of silently dropping catalog metadata when /Encrypt persists", () => {
    const encryptedRich = encryptPdfBytes(richPdf, { userPassword: "old" }).bytes;
    // Simulate PDFium leaving /Encrypt in trailer while catalog metadata keys exist
    const { pdfium } = makeSaveMock(encryptedRich);
    expect(() =>
      exportWithOptionalEncryption(
        pdfium,
        1,
        encryptedRich.buffer as ArrayBuffer,
        { encryption: { userPassword: "new" } },
        "old",
      ),
    ).toThrow(/Cannot re-encrypt document without losing catalog metadata/);
  });
});
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI mock symbols
