import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stampBarcodeOnPdf } from "../src/barcode-qr.js";
import { applyHeadersFootersAndBates } from "../src/pdf-bates-stamp.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { convertPdfColorSpace, flattenPdfTransparency } from "../src/pdf-flatten-colors.js";
import { downsampleImageXObjectsAsync } from "../src/pdf-image-optimize.js";
import {
  detectPiiInPages,
  PII_DETECTION_DISCLAIMER,
  sanitizePdfDocument,
} from "../src/pdf-pii-sanitize.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  saveLinksToPdf,
  saveOutlinesToPdf,
  savePageLabelsToPdf,
} from "../src/pdf-structure-edit.js";
import { embedUnembeddedFonts, tagPdfForPdfUa } from "../src/pdf-ua-tagger.js";
import { repairExtractedParentFields } from "../src/worker/pdf-extract-parents.js";
import { ensureAcroFormInPdf } from "../src/worker/pdf-merge-meta.js";
import { finalizeEncryptedMergeBytes } from "../src/worker/pdf-worker-save.js";
import { extractPageFormFields } from "../src/worker/pdfium-forms.js";
import {
  loadPdfBytesHandle,
  mergePdfDocumentDeferred,
  savePdfDocument,
} from "../src/worker/pdfium-page-ops.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WASM_JS = path.resolve(TEST_DIR, "../assets/wasm/pdfium.js");
const WASM_BIN = path.resolve(TEST_DIR, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = fs.existsSync(WASM_JS) && fs.existsSync(WASM_BIN);

function buildPdf(objs: string[], rootNum = 1, extraTrailer = ""): Uint8Array {
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (let i = 0; i < objs.length; i++) {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefOff = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${rootNum} 0 R ${extraTrailer}>>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

let cachedPdfium: Promise<PdfiumModule> | null = null;
function loadPdfium(): Promise<PdfiumModule> {
  if (cachedPdfium) return cachedPdfium;
  cachedPdfium = (async () => {
    const req = createRequire(import.meta.url);
    const wasmDir = path.dirname(WASM_JS);
    const scriptText = fs.readFileSync(WASM_JS, "utf8");
    const pdfiumWasm = fs.readFileSync(WASM_BIN);
    return new Promise<PdfiumModule>((resolve, reject) => {
      const config: Record<string, unknown> = {
        wasmBinary: pdfiumWasm,
        onRuntimeInitialized: () => {
          (config._FPDF_InitLibrary as () => void)();
          resolve(config as unknown as PdfiumModule);
        },
        onAbort: (r: unknown) => reject(new Error(`PDFium abort: ${String(r)}`)),
      };
      new Function("Module", "require", "__dirname", "__filename", scriptText)(
        config,
        req,
        wasmDir,
        WASM_JS,
      );
    });
  })();
  return cachedPdfium;
}

describe("PR 2 pure-JS security, PII, sanitize, side-copy, and inflate cap checks", () => {
  it("#815 rejects encrypted PDFs across all public PDF editing functions", () => {
    const base = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
    ]);
    const enc = encryptPdfBytes(base, { userPassword: "secret", algorithm: "rc4-128" }).bytes;
    expect(() => sanitizePdfDocument(enc)).toThrow(/encrypted/i);
    expect(() => flattenPdfTransparency(enc)).toThrow(/encrypted/i);
    expect(() => convertPdfColorSpace(enc, "grayscale")).toThrow(/encrypted/i);
    expect(() =>
      stampBarcodeOnPdf(enc, {
        kind: "code128",
        payload: "T",
        pageIndex: 0,
        x: 10,
        y: 10,
        width: 80,
        height: 20,
      }),
    ).toThrow(/encrypted/i);
    expect(() => saveOutlinesToPdf(enc, [{ id: "1", title: "A", pageIndex: 0 }])).toThrow(
      /encrypted/i,
    );
    expect(() => savePageLabelsToPdf(enc, [{ startPage: 0, style: "D" }])).toThrow(/encrypted/i);
    expect(() =>
      saveLinksToPdf(enc, [{ pageIndex: 0, rect: [0, 0, 10, 10], uri: "https://a.com" }]),
    ).toThrow(/encrypted/i);
    expect(() => applyHeadersFootersAndBates(enc, { prefix: "ID-" })).toThrow(/encrypted/i);
    expect(() => tagPdfForPdfUa(enc, { title: "T", lang: "ko-KR" })).toThrow(/encrypted/i);
    expect(() => embedUnembeddedFonts(enc)).toThrow(/encrypted/i);
  });

  it("#820 detects foreigner registration numbers, hyphenless/spaced RRNs, +82, dot phones, and rejects invalid dates", () => {
    const text = [
      "외국인: 900101-5234567",
      "무하이픈: 9001011234567",
      "공백하이픈: 900101 - 1234567",
      "국제번호1: +82-10-1234-5678",
      "국제번호2: +82 10-1234-5678",
      "점구분: 010.1234.5678",
      "잘못된날짜: 900230-1234567",
    ].join("\n");
    const matches = detectPiiInPages([{ pageIndex: 0, text }]);
    const vals = matches.map((m) => m.value);
    expect(vals).toContain("900101-5234567");
    expect(vals).toContain("9001011234567");
    expect(vals).toContain("900101 - 1234567");
    expect(vals).toContain("+82-10-1234-5678");
    expect(vals).toContain("+82 10-1234-5678");
    expect(vals).toContain("010.1234.5678");
    expect(vals).not.toContain("900230-1234567");
    expect(PII_DETECTION_DISCLAIMER.ko.length).toBeGreaterThan(10);
    expect(PII_DETECTION_DISCLAIMER.en.length).toBeGreaterThan(10);
  });

  it("#861 removes unreachable orphan metadata/attachment/JS payloads and verifies clean output", () => {
    const pdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R /OpenAction 5 0 R /Names << /EmbeddedFiles 6 0 R >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
        "<< /Type /Page /Parent 2 0 R >>",
        "<< /Type /Metadata /Length 14 >>\nstream\nSECRET-XMP-TAG\nendstream",
        "<< /S /JavaScript /JS (alert(1)) >>",
        "<< /Names [(secret.txt) 7 0 R] >>",
        "<< /Type /Filespec /EF << /F 8 0 R >> >>",
        "<< /Length 16 >>\nstream\nSECRET-ATTACH-OK\nendstream",
        "<< /Author (SECRET-AUTHOR) >>",
      ],
      1,
      "/Info 9 0 R ",
    );
    const res = sanitizePdfDocument(pdf);
    const outText = new TextDecoder("latin1").decode(res.bytes);
    expect(outText).not.toContain("SECRET-XMP-TAG");
    expect(outText).not.toContain("SECRET-ATTACH-OK");
    expect(outText).not.toContain("SECRET-AUTHOR");
    expect(outText).not.toContain("alert(1)");
    expect(res.removedCategories).toEqual(
      expect.arrayContaining(["metadata", "javascript", "attachments", "actions"]),
    );
  });

  it("#860 strips /Thumb, /PieceInfo, matching /Alt, and warns on matching /Info, /Title, and residual bytes", () => {
    const pdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
        "<< /Type /Page /Parent 2 0 R /Thumb 4 0 R /PieceInfo << /App 1 >> /Alt (SECRET99) >>",
        "<< /Length 4 >>\nstream\nabcd\nendstream",
        "<< /Title (Bookmark SECRET99) >>",
        "<< /Author (Doc SECRET99) >>",
      ],
      1,
      "/Info 6 0 R ",
    );
    const res = scrubRedactedSideCopies(pdf, ["SECRET99"]);
    const outText = new TextDecoder("latin1").decode(res.bytes);
    expect(res.scrubbedThumbCount).toBe(1);
    expect(res.scrubbedPieceInfoCount).toBe(1);
    expect(res.scrubbedAltCount).toBe(1);
    expect(outText).not.toContain("/Thumb");
    expect(outText).not.toContain("/PieceInfo");
    expect(outText).not.toContain("/Alt");
    // /Info is cleared unconditionally; /Outlines is preserved and warned without PII (#3965).
    expect(outText).not.toContain("Doc SECRET99");
    expect(outText).toContain("Bookmark SECRET99");
    expect(res.warnings.some((w) => w.includes("Info"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("Outlines"))).toBe(true);
    expect(res.warnings.every((w) => !w.includes("SECRET99"))).toBe(true);
  });

  it("#863 enforces per-image and cumulative decompression caps on FlateDecode images", async () => {
    // Declared 4x4 RGB (48 bytes + 4 predictor = 52 byte cap), actual stream inflates to 100KB zeros!
    const hugeZeros = new Uint8Array(100_000);
    const bomb = zlibDeflateSync(hugeZeros);
    const head = encodeRawLatin1(
      `<< /Type /XObject /Subtype /Image /Width 4 /Height 4 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /Length ${bomb.byteLength} >>\nstream\n`,
    );
    const tail = encodeRawLatin1("\nendstream");
    const body = new Uint8Array(head.byteLength + bomb.byteLength + tail.byteLength);
    body.set(head, 0);
    body.set(bomb, head.byteLength);
    body.set(tail, head.byteLength + bomb.byteLength);
    const res = await downsampleImageXObjectsAsync(
      [{ objectNumber: 5, generationNumber: 0, bodyBytes: body }],
      72,
    );
    expect(res.skippedOversizedImageCount).toBe(1);
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.objects[0]?.bodyBytes).toEqual(body);
  });
});

describe.skipIf(!hasPdfiumWasm)("PR 2 real PDFium WASM regressions", () => {
  it("#827 preserves radio button group names and types when merging into encrypted PDF without outlines", async () => {
    const pdfium = await loadPdfium();
    const destPlain = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
    ]);
    const destEnc = encryptPdfBytes(destPlain, { userPassword: "pw1", algorithm: "rc4-128" }).bytes;
    const srcRadio = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R /Annots [5 0 R 6 0 R] >>",
      "<< /FT /Btn /Ff 49152 /T (g) /V /OptA /Kids [5 0 R 6 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /P 3 0 R /Rect [20 20 40 40] /AS /OptA >>",
      "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /P 3 0 R /Rect [60 20 80 40] /AS /Off >>",
    ]);

    const h = loadPdfBytesHandle(pdfium, destEnc, "pw1");
    try {
      const deferred = mergePdfDocumentDeferred(pdfium, h.docHandle, srcRadio, 1);
      try {
        const saved = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
        const reEnc = finalizeEncryptedMergeBytes(
          pdfium,
          h.docHandle,
          saved,
          destEnc,
          "pw1",
          [],
          (plain) =>
            ensureAcroFormInPdf(repairExtractedParentFields(plain, srcRadio, { minPageIndex: 1 })),
        );
        const hr = loadPdfBytesHandle(pdfium, reEnc, "pw1");
        try {
          const fields = extractPageFormFields(pdfium, hr.docHandle, 1, 300, 300);
          expect(fields.length).toBe(2);
          expect(fields.every((f) => f.name === "g")).toBe(true);
          expect(fields.every((f) => f.type === "radio")).toBe(true);
        } finally {
          pdfium._FPDF_CloseDocument(hr.docHandle);
          pdfium._free(hr.dataPtr);
        }
      } finally {
        deferred.closeSource();
      }
    } finally {
      pdfium._FPDF_CloseDocument(h.docHandle);
      pdfium._free(h.dataPtr);
    }
  });
});
