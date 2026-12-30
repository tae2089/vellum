import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { scrubAltTextMetadata } from "../src/pdf-alt-text-scrub.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { detectPdfEncryptionState } from "../src/pdf-encrypt-detect.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { decodePdfStringFull } from "../src/pdf-string-decode.js";
import {
  compareAuxScrubReports,
  scrubAuxMetadataWithStatus,
} from "../src/worker/pdf-aux-scrub-status.js";
import { executeWorkerExtractPages } from "../src/worker/pdf-worker-page-ops.js";
import {
  runWorkerSaveDocument,
  validateSaveOptionCompatibility,
} from "../src/worker/pdf-worker-save.js";
import {
  type FormFieldNameResolveStats,
  MAX_FORM_FIELD_NAME_DEPTH,
  scrubRedactedFieldValues,
  scrubRedactedFieldValuesDetailed,
} from "../src/worker/pdfium-redaction-scrub.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function utf16BeLiteral(text: string): string {
  const bytes = [0xfe, 0xff];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    bytes.push((c >> 8) & 0xff, c & 0xff);
  }
  return `(${bytes.map((b) => `\\${b.toString(8).padStart(3, "0")}`).join("")})`;
}

function utf16LeHex(text: string): string {
  let hex = "FFFE";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    hex += (c & 0xff).toString(16).toUpperCase().padStart(2, "0");
    hex += ((c >> 8) & 0xff).toString(16).toUpperCase().padStart(2, "0");
  }
  return `<${hex}>`;
}

function utf8BomHex(text: string): string {
  const raw = new TextEncoder().encode(text);
  const hex = Array.from(raw, (b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `<EFBBBF${hex}>`;
}

function asciiHexEncode(data: Uint8Array): Uint8Array {
  const hex = Array.from(data, (b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return encodeRawLatin1(`${hex}>`);
}

function ascii85Encode(data: Uint8Array): Uint8Array {
  let out = "";
  for (let i = 0; i < data.length; i += 4) {
    const chunk = data.subarray(i, i + 4);
    let val = 0;
    for (let j = 0; j < 4; j++) val = val * 256 + (chunk[j] ?? 0);
    if (chunk.length === 4 && val === 0) {
      out += "z";
      continue;
    }
    const digits: number[] = [];
    for (let j = 0; j < 5; j++) {
      digits.unshift(val % 85);
      val = Math.floor(val / 85);
    }
    const emit = chunk.length === 4 ? 5 : chunk.length + 1;
    out += digits
      .slice(0, emit)
      .map((d) => String.fromCharCode(d + 33))
      .join("");
  }
  return encodeRawLatin1(`${out}~>`);
}

function buildPdf(objects: readonly string[], trailerExtra = ""): Uint8Array {
  const header = "%PDF-1.7\n";
  const parts: string[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;
  for (const obj of objects) {
    offsets.push(cursor);
    const chunk = obj.endsWith("\n") ? obj : `${obj}\n`;
    parts.push(chunk);
    cursor += chunk.length;
  }
  const xrefOffset = cursor;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  parts.push(
    `${xref}trailer\n<< /Size ${offsets.length} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  return encodeRawLatin1(parts.join(""));
}

function buildBinaryPdf(
  objects: readonly { id: number; dict: string; stream?: Uint8Array }[],
): Uint8Array {
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.7\n")];
  const offsets = new Map<number, number>();
  let cursor = chunks[0]?.byteLength ?? 0;
  let maxId = 1;
  for (const obj of objects) {
    maxId = Math.max(maxId, obj.id);
    offsets.set(obj.id, cursor);
    const head = encodeRawLatin1(`${obj.id} 0 obj\n${obj.dict}`);
    chunks.push(head);
    cursor += head.byteLength;
    if (obj.stream) {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(sHead, obj.stream, sTail);
      cursor += sHead.byteLength + obj.stream.byteLength + sTail.byteLength;
    } else {
      const tail = encodeRawLatin1("\nendobj\n");
      chunks.push(tail);
      cursor += tail.byteLength;
    }
  }
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) {
    const off = offsets.get(i);
    xref +=
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n";
  }
  chunks.push(
    encodeRawLatin1(
      `${xref}trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

function makeSaveMockPdfium(plainBytes: Uint8Array): PdfiumModule {
  let mem = new Uint8Array(Math.max(65_536, plainBytes.byteLength * 4));
  const callbacks = new Map<number, (pThis: number, pData: number, size: number) => number>();
  let nextCb = 1;
  let allocPtr = 1024;
  // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
  return {
    get HEAPU8() {
      return mem;
    },
    get HEAP32() {
      return new Int32Array(mem.buffer);
    },
    _malloc: (size: number) => {
      const ptr = allocPtr;
      allocPtr += Math.max(16, Math.ceil(size / 8) * 8);
      if (allocPtr > mem.byteLength) {
        const grown = new Uint8Array(allocPtr * 2);
        grown.set(mem);
        mem = grown;
      }
      return ptr;
    },
    _free: () => {},
    _FPDF_LoadMemDocument: () => 2,
    _FPDF_CreateNewDocument: () => 3,
    _FPDF_ImportPages: () => 1,
    _FPDF_ImportPagesByIndex: () => 1,
    _FPDF_CloseDocument: () => {},
    _FPDFBookmark_GetFirstChild: () => 0,
    _FPDF_SaveAsCopy: (_doc: number, structPtr: number) => {
      const cbPtr = new Int32Array(mem.buffer)[(structPtr >> 2) + 1];
      const cb = callbacks.get(cbPtr);
      const dataPtr = allocPtr;
      allocPtr += plainBytes.byteLength + 16;
      if (allocPtr > mem.byteLength) {
        const grown = new Uint8Array(allocPtr * 2);
        grown.set(mem);
        mem = grown;
      }
      mem.set(plainBytes, dataPtr);
      cb?.(0, dataPtr, plainBytes.byteLength);
      return 1;
    },
    addFunction: (fn: (pThis: number, pData: number, size: number) => number) => {
      const id = nextCb++;
      callbacks.set(id, fn);
      return id;
    },
    removeFunction: (id: number) => {
      callbacks.delete(id);
    },
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
}

describe("Phase 95-4: Form & Alt-Text Scrubbing (#1338, #1339, #1559, #1560, #1723)", () => {
  describe("#1338: Consistent scrubbing across regular, removeSecurity, and extract paths", () => {
    const formPdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
      "2 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj",
      "3 0 obj\n<< /Fields [5 0 R] >>\nendobj",
      "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R] >>\nendobj",
      "5 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (ssn) /V (TEST-VAL-001) /DV (TEST-DEF-001) /RV (TEST-RV-001) >>\nendobj",
    ]);

    it("clears /V, /DV, /RV on regular save, encrypted save, and removeSecurity save", () => {
      const enc = encryptPdfBytes(formPdf, { userPassword: "pw-test" }).bytes;
      expect(detectPdfEncryptionState(enc)).toBe("encrypted");

      const mockPdfium = makeSaveMockPdfium(formPdf);
      const makeRuntime = (bytes: Uint8Array, pwd?: string) => ({
        requireDoc: () => ({
          pdfium: mockPdfium,
          docHandle: 1,
          pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 as const }],
        }),
        readDocBytes: () => bytes,
        isDirty: () => true,
        getPassword: () => pwd,
        assertNotCorrupted: () => {},
      });

      const scrub = (b: Uint8Array) => scrubRedactedFieldValues(b, new Set(["ssn"]));

      // 1) Regular unencrypted save
      const regularOut = new Uint8Array(
        runWorkerSaveDocument(
          makeRuntime(formPdf),
          undefined,
          () => formPdf.slice().buffer,
          scrub,
          (b) => b,
        ),
      );
      const regularText = decodeRawLatin1(regularOut);
      expect(regularText).not.toContain("TEST-VAL-001");
      expect(regularText).not.toContain("TEST-DEF-001");
      expect(regularText).not.toContain("TEST-RV-001");

      // 2) Encrypted save (re-encrypt path)
      const encSaved = new Uint8Array(
        runWorkerSaveDocument(
          makeRuntime(enc, "pw-test"),
          undefined,
          () => enc.slice().buffer,
          scrub,
          (b) => b,
        ),
      );
      expect(detectPdfEncryptionState(encSaved)).toBe("encrypted");

      // 3) Password-removed save (removeSecurity: true) MUST scrub and run optimize
      let optimizedCalled = false;
      const removedOut = new Uint8Array(
        runWorkerSaveDocument(
          makeRuntime(enc, "pw-test"),
          { removeSecurity: true, optimize: { removeUnusedObjects: true } },
          () => enc.slice().buffer,
          scrub,
          (b) => {
            optimizedCalled = true;
            return b;
          },
        ),
      );
      expect(detectPdfEncryptionState(removedOut)).toBe("unencrypted");
      expect(optimizedCalled).toBe(true);
      const removedText = decodeRawLatin1(removedOut);
      expect(removedText).not.toContain("TEST-VAL-001");
      expect(removedText).not.toContain("TEST-DEF-001");
      expect(removedText).not.toContain("TEST-RV-001");
    });

    it("rejects incompatible save options and signed removeSecurity silently ignored", () => {
      expect(() =>
        validateSaveOptionCompatibility({
          removeSecurity: true,
          encryption: { userPassword: "abc" },
        }),
      ).toThrowError(VellumError);

      const signed = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Sig << /ByteRange [0 1 2 3] >> >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
      ]);
      const runtime = {
        requireDoc: () => ({
          pdfium: makeSaveMockPdfium(signed),
          docHandle: 1,
          pages: [],
        }),
        readDocBytes: () => signed,
        isDirty: () => false,
        getPassword: () => undefined,
      };
      expect(() =>
        runWorkerSaveDocument(
          runtime,
          { removeSecurity: true },
          () => signed.slice().buffer,
          (b) => b,
          (b) => b,
        ),
      ).toThrowError(/digital signatures/);
    });

    it("scrubs extracted pages and refuses extraction on corrupted documents", () => {
      const mockPdfium = makeSaveMockPdfium(formPdf);
      let corrupted = false;
      const runtime = {
        assertNotCorrupted: (op: string) => {
          if (corrupted) {
            throw new VellumError("PAGE_OPERATION_FAILED", `Cannot ${op}: document corrupted.`);
          }
        },
        requireDoc: () => ({ pdfium: mockPdfium, docHandle: 1, pageCount: 1 }),
        readDocBytes: () => formPdf,
        getPassword: () => undefined,
      } as unknown as PdfiumRuntime;

      const extracted = executeWorkerExtractPages(runtime, [0], new Set(["ssn"]));
      const extractedText = decodeRawLatin1(new Uint8Array(extracted.pdfBytes));
      expect(extractedText).not.toContain("TEST-VAL-001");
      expect(extractedText).not.toContain("TEST-DEF-001");
      expect(extractedText).not.toContain("TEST-RV-001");

      corrupted = true;
      expect(() => executeWorkerExtractPages(runtime, [0], new Set(["ssn"]))).toThrowError(
        /corrupted/,
      );
    });
  });

  describe("#1559: Scrub across all form structures, Korean & repeating fields, fail closed", () => {
    it("scrubs repeating Korean fields, merged widgets, /AS, /AP, and exclusive indirect values while preserving unmasked fields", () => {
      const korParent = encodePdfUnicodeString("신청자");
      const korPhone = encodePdfUnicodeString("전화");
      const korName = encodePdfUnicodeString("이름");
      const pdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        "3 0 obj\n<< /Fields [4 0 R] >>\nendobj",
        `4 0 obj\n<< /T ${korParent} /Kids [5 0 R 6 0 R 7 0 R] >>\nendobj`,
        `5 0 obj\n<< /T 12 0 R /Parent 4 0 R /V 8 0 R /DV (010-0000-0000) /RV (010-1111-2222) /AS /On /AP << /N 9 0 R >> >>\nendobj`,
        `6 0 obj\n<< /T ${korPhone} /Parent 4 0 R /V (010-1111-2222) /DV (010-9999-8888) >>\nendobj`,
        `7 0 obj\n<< /T ${korName} /Parent 4 0 R /V 10 0 R /DV (UNMASKED-DEF) /AP << /N 11 0 R >> >>\nendobj`,
        "8 0 obj\n(010-SECRET-1111)\nendobj",
        "9 0 obj\n<< /Type /XObject /Subtype /Form >>\nstream\n(010-SECRET-1111) Tj\nendstream\nendobj",
        "10 0 obj\n(KEEP-NAME-USER)\nendobj",
        "11 0 obj\n<< /Type /XObject /Subtype /Form >>\nstream\n(KEEP-APPEARANCE) Tj\nendstream\nendobj",
        `12 0 obj\n${korPhone}\nendobj`,
      ]);

      const report = scrubRedactedFieldValuesDetailed(pdf, new Set(["신청자.전화"]));
      const out = decodeRawLatin1(report.bytes);
      expect(report.scrubbedFieldObjects).toBe(2);
      expect(report.scrubbedIndirectObjects).toBe(2); // obj 8 (/V) and obj 9 (/AP /N)
      expect(out).not.toContain("010-SECRET-1111");
      expect(out).not.toContain("010-0000-0000");
      expect(out).not.toContain("010-1111-2222");
      expect(out).not.toContain("010-9999-8888");
      // Unmasked field and its indirect value + appearance remain intact
      expect(out).toContain("KEEP-NAME-USER");
      expect(out).toContain("UNMASKED-DEF");
      expect(out).toContain("KEEP-APPEARANCE");
    });

    it("fails closed on /XFA forms, dangling indirect value refs, /ObjStm, and unmatched strict fields", () => {
      const xfaPdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        "3 0 obj\n<< /XFA (template) /Fields [] >>\nendobj",
      ]);
      expect(() => scrubRedactedFieldValues(xfaPdf, new Set(["ssn"]))).toThrowError(/\/XFA/);

      const danglingPdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        "3 0 obj\n<< /Fields [4 0 R] >>\nendobj",
        "4 0 obj\n<< /T (ssn) /V 99 0 R >>\nendobj",
      ]);
      expect(() => scrubRedactedFieldValues(danglingPdf, new Set(["ssn"]))).toThrowError(
        /missing indirect value object 99/,
      );

      const plainMissing = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        "3 0 obj\n<< /Fields [] >>\nendobj",
      ]);
      expect(() =>
        scrubRedactedFieldValues(plainMissing, new Set(["missing"]), {
          requireAllFieldsMatched: true,
        }),
      ).toThrowError(/not found/);
    });
  });

  describe("#1723: Memoized parent name resolution, depth cap, and linear scaling", () => {
    it("enforces nesting depth limit and cycle detection with PDF_STRUCTURE_LIMIT_EXCEEDED", () => {
      const depth = MAX_FORM_FIELD_NAME_DEPTH + 2;
      const objs = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        "3 0 obj\n<< /Fields [4 0 R] >>\nendobj",
      ];
      for (let i = 0; i < depth; i++) {
        const id = 4 + i;
        const parent = i === 0 ? "" : ` /Parent ${id - 1} 0 R`;
        const val = i === depth - 1 ? " /V (SECRET)" : "";
        objs.push(`${id} 0 obj\n<< /T (n${i})${parent}${val} >>\nendobj`);
      }
      const deepPdf = buildPdf(objs);
      try {
        scrubRedactedFieldValues(deepPdf, new Set(["target"]));
        expect.unreachable("should throw PDF_STRUCTURE_LIMIT_EXCEEDED");
      } catch (err) {
        expect(err).toBeInstanceOf(VellumError);
        expect((err as VellumError).code).toBe("PDF_STRUCTURE_LIMIT_EXCEEDED");
      }

      const cyclePdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        "3 0 obj\n<< /Fields [4 0 R] >>\nendobj",
        "4 0 obj\n<< /T (a) /Parent 5 0 R >>\nendobj",
        "5 0 obj\n<< /T (b) /Parent 4 0 R >>\nendobj",
      ]);
      expect(() => scrubRedactedFieldValues(cyclePdf, new Set(["a.b"]))).toThrowError(
        /Cycle detected/,
      );
    });

    it("scales linearly (2x fields ≈ 2x visited nodes) and preserves multi-level Korean names", () => {
      const ancestorLabel = (i: number) => (i === 0 ? "기관" : i === 9 ? "신청자" : `부서${i}`);
      const leafLabel = (j: number) => (j === 0 ? "주민번호" : `항목${j}`);
      const buildWide = (leafCount: number) => {
        const ancCount = 10;
        const objs = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj",
          "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
          "3 0 obj\n<< /Fields [4 0 R] >>\nendobj",
        ];
        for (let i = 0; i < ancCount; i++) {
          const id = 4 + i;
          const parent = i === 0 ? "" : ` /Parent ${id - 1} 0 R`;
          objs.push(
            `${id} 0 obj\n<< /T ${encodePdfUnicodeString(ancestorLabel(i))}${parent} >>\nendobj`,
          );
        }
        const leafParent = 4 + ancCount - 1;
        for (let j = 0; j < leafCount; j++) {
          const id = 4 + ancCount + j;
          const name = encodePdfUnicodeString(leafLabel(j));
          objs.push(
            `${id} 0 obj\n<< /T ${name} /Parent ${leafParent} 0 R /V (VAL-${j}) /DV (DEF-${j}) >>\nendobj`,
          );
        }
        return buildPdf(objs);
      };

      const stats1: FormFieldNameResolveStats = {
        visitedNodes: 0,
        cacheHits: 0,
        resolvedFields: 0,
      };
      const stats2: FormFieldNameResolveStats = {
        visitedNodes: 0,
        cacheHits: 0,
        resolvedFields: 0,
      };
      const targetName = "기관.부서1.부서2.부서3.부서4.부서5.부서6.부서7.부서8.신청자.주민번호";

      const res1 = scrubRedactedFieldValuesDetailed(buildWide(100), new Set([targetName]), {
        stats: stats1,
      });
      const res2 = scrubRedactedFieldValuesDetailed(buildWide(200), new Set([targetName]), {
        stats: stats2,
      });

      expect(res1.matchedFields).toEqual([targetName]);
      expect(res2.matchedFields).toEqual([targetName]);
      expect(decodeRawLatin1(res1.bytes)).not.toContain("VAL-0");
      expect(decodeRawLatin1(res1.bytes)).toContain("VAL-1");
      // Strictly linear: 10 ancestors + N leaves
      const ratio = stats2.visitedNodes / stats1.visitedNodes;
      expect(ratio).toBeGreaterThan(1.8);
      expect(ratio).toBeLessThan(2.1);
      expect(stats2.cacheHits).toBeGreaterThanOrEqual(199);
    });

    it("rethrows PDF_STRUCTURE_LIMIT_EXCEEDED directly on encrypted save path", () => {
      const enc = encryptPdfBytes(
        buildPdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
          "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        ]),
        { userPassword: "pw" },
      ).bytes;
      const runtime = {
        requireDoc: () => ({ pdfium: makeSaveMockPdfium(enc), docHandle: 1, pages: [] }),
        readDocBytes: () => enc,
        isDirty: () => true,
        getPassword: () => "pw",
      };
      let calls = 0;
      expect(() =>
        runWorkerSaveDocument(
          runtime,
          undefined,
          () => enc.slice().buffer,
          () => {
            calls += 1;
            throw new VellumError("PDF_STRUCTURE_LIMIT_EXCEEDED", "depth cap exceeded");
          },
          (b) => b,
        ),
      ).toThrowError(VellumError);
      expect(calls).toBe(1);
    });
  });

  describe("#1339: 3-state auxiliary metadata scrub status (encrypted vs unencrypted)", () => {
    it("distinguishes cleaned, not-applicable, and unable-to-clean and matches encrypted vs unencrypted", () => {
      const plainWithAux = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /Thumb 4 0 R /PieceInfo << /App 1 >> /StructParents 5 0 R >>\nendobj",
        "4 0 obj\n<< /Width 1 /Height 1 >>\nendobj",
        `5 0 obj\n<< /Type /StructElem /S /Figure /Alt ${encodePdfUnicodeString("홍길동 사진")} >>\nendobj`,
      ]);
      const cleanPlain = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj",
      ]);

      // not-applicable
      const na = scrubAuxMetadataWithStatus(cleanPlain, ["홍길동"]);
      expect(na.status).toBe("not-applicable");
      expect(na.categories.thumbnails.status).toBe("not-applicable");
      expect(na.categories.pieceInfo.status).toBe("not-applicable");
      expect(na.categories.altText.status).toBe("not-applicable");

      // cleaned (unencrypted)
      const plainReport = scrubAuxMetadataWithStatus(plainWithAux, ["홍길동"]);
      expect(plainReport.status).toBe("cleaned");
      expect(plainReport.decryptedForScrub).toBe(false);
      expect(plainReport.categories.thumbnails.status).toBe("cleaned");
      expect(plainReport.categories.pieceInfo.status).toBe("cleaned");
      expect(plainReport.categories.altText.status).toBe("cleaned");

      // encrypted without decrypt callback -> unable-to-clean
      const enc = encryptPdfBytes(plainWithAux, { userPassword: "pw" }).bytes;
      const unable = scrubAuxMetadataWithStatus(enc, ["홍길동"]);
      expect(unable.status).toBe("unable-to-clean");
      expect(unable.encryptionState).toBe("encrypted");
      expect(unable.warnings.length).toBeGreaterThan(0);
      expect(() => scrubAuxMetadataWithStatus(enc, ["홍길동"], { strict: true })).toThrowError(
        VellumError,
      );

      // encrypted WITH decrypt + reEncrypt -> cleaned & equivalent to unencrypted
      const encReport = scrubAuxMetadataWithStatus(enc, ["홍길동"], {
        decrypt: () => plainWithAux,
        reEncrypt: (cleaned) => encryptPdfBytes(cleaned, { userPassword: "pw" }).bytes,
      });
      expect(encReport.status).toBe("cleaned");
      expect(encReport.decryptedForScrub).toBe(true);
      expect(detectPdfEncryptionState(encReport.bytes)).toBe("encrypted");
      const cmp = compareAuxScrubReports(encReport, plainReport);
      expect(cmp.equivalent).toBe(true);
      expect(cmp.differences).toEqual([]);

      // unknown encryption state -> unable-to-clean
      const unknown = scrubAuxMetadataWithStatus(encodeRawLatin1("%PDF-1.7\ncorrupt"), ["홍길동"]);
      expect(unknown.status).toBe("unable-to-clean");
      expect(unknown.encryptionState).toBe("unknown");
    });
  });

  describe("#1560: Encoding-agnostic alt-text scrubbing (Korean, hex, UTF-16, compressed)", () => {
    it("decodes literal escapes, octal, line continuation, odd hex, UTF-16BE/LE, and UTF-8 BOM", () => {
      expect(decodePdfStringFull("(Sec\\162\\\net (ok))").value).toBe("Secret (ok)");
      expect(decodePdfStringFull("<536563726574>").value).toBe("Secret");
      expect(decodePdfStringFull("<414>").value).toBe("A@");
      expect(decodePdfStringFull(utf16BeLiteral("주민번호")).value).toBe("주민번호");
      expect(decodePdfStringFull(utf16LeHex("홍길동")).value).toBe("홍길동");
      expect(decodePdfStringFull(utf8BomHex("기밀문서")).value).toBe("기밀문서");
    });

    it("scrubs Korean alt text across UTF-16BE hex/literal, UTF-16LE, indirect refs, and preserves unrelated (#960)", () => {
      const pdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj",
        `3 0 obj\n<< /Type /StructElem /Alt ${encodePdfUnicodeString("홍길동 사진")} >>\nendobj`,
        `4 0 obj\n<< /Type /StructElem /Alt ${utf16BeLiteral("홍길동 문서")} >>\nendobj`,
        `5 0 obj\n<< /Type /StructElem /ActualText ${utf16LeHex("홍길동 표")} >>\nendobj`,
        "6 0 obj\n<< /Type /StructElem /Alt 7 0 R >>\nendobj",
        `7 0 obj\n${utf8BomHex("홍길동 첨부")}\nendobj`,
        `8 0 obj\n<< /Type /StructElem /Alt ${encodePdfUnicodeString("이영희 분석 차트")} >>\nendobj`,
        "9 0 obj\n<< /Type /StructElem /Alt (Sales chart 2010 total) >>\nendobj",
      ]);

      // Decomposed Hangul (NFD) token matches composed Hangul (NFC) alt text
      const res = scrubAltTextMetadata(pdf, ["홍길동".normalize("NFD"), "10"]);
      expect(res.scrubbedAltCount).toBe(4);
      expect(res.unverifiableCount).toBe(0);
      const text = decodeRawLatin1(res.bytes);
      expect(text).toContain("Sales chart 2010 total"); // #960 preserved!
      expect(text).toContain(encodePdfUnicodeString("이영희 분석 차트")); // unrelated preserved!
      expect(text).not.toContain(utf8BomHex("홍길동 첨부"));
    });

    it("produces identical results across FlateDecode, ASCIIHex, chained, and ASCII85 marked-content streams", () => {
      const mcText = `/Figure << /Alt ${encodePdfUnicodeString("홍길동 기밀")} >> BDC EMC /Figure << /Alt (Sales chart 2010 total) >> BDC EMC`;
      const raw = encodeRawLatin1(mcText);
      const flate = zlibDeflateSync(raw);
      const ahx = asciiHexEncode(raw);
      const chained = asciiHexEncode(flate);
      const a85 = ascii85Encode(raw);

      const variants: Array<{ label: string; dict: string; stream: Uint8Array }> = [
        { label: "plain", dict: `<< /Length ${raw.byteLength} >>`, stream: raw },
        {
          label: "flate",
          dict: `<< /Filter /FlateDecode /Length ${flate.byteLength} >>`,
          stream: flate,
        },
        {
          label: "flate-array",
          dict: `<< /Filter [/FlateDecode] /Length ${flate.byteLength} >>`,
          stream: flate,
        },
        {
          label: "asciihex",
          dict: `<< /Filter /ASCIIHexDecode /Length ${ahx.byteLength} >>`,
          stream: ahx,
        },
        {
          label: "chained",
          dict: `<< /Filter [/ASCIIHexDecode /FlateDecode] /Length ${chained.byteLength} >>`,
          stream: chained,
        },
        {
          label: "ascii85",
          dict: `<< /Filter /ASCII85Decode /Length ${a85.byteLength} >>`,
          stream: a85,
        },
      ];

      for (const v of variants) {
        const pdf = buildBinaryPdf([
          { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
          { id: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
          { id: 3, dict: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
          { id: 4, dict: v.dict, stream: v.stream },
        ]);
        const res = scrubAltTextMetadata(pdf, ["홍길동", "10"]);
        expect(res.scrubbedAltCount, v.label).toBe(1);
        expect(res.unverifiableCount, v.label).toBe(0);
      }
    });

    it("reports unverifiable alt-text encodings and unsupported stream filters explicitly", () => {
      const pdf = buildBinaryPdf([
        { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, dict: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /StructParents 5 0 R >>" },
        {
          id: 4,
          dict: "<< /Filter /RunLengthDecode /Length 4 >>",
          stream: encodeRawLatin1("DATA"),
        },
        { id: 5, dict: "<< /Type /StructElem /Alt <ZZZ> >>" },
      ]);
      const res = scrubAltTextMetadata(pdf, ["secret"]);
      expect(res.unverifiableCount).toBeGreaterThanOrEqual(2);
      expect(res.warnings.some((w) => w.includes("invalid-hex"))).toBe(true);
      expect(res.warnings.some((w) => w.includes("unsupported-filter:RunLengthDecode"))).toBe(true);
    });
  });
});
