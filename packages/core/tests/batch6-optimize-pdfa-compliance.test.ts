import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { validatePdfCompliance } from "../src/compliance.js";
import { optimizePdfBytes } from "../src/pdf-optimizer.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";
import { buildValidSrgbIccProfile } from "../src/pdfa-icc-profile.js";
import { handlePdfWorkerOffloadOp } from "../src/worker/pdf-worker-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";

const ENCRYPTED_FIXTURE = new Uint8Array(
  fs.readFileSync(path.resolve(process.cwd(), "tests/fixtures/encrypted-sample.pdf")),
);

function buildPdf(objs: string[], trailerExtra = ""): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const obj of objs) {
    offs.push(out.length);
    out += obj;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

describe("Batch 6 regressions (#396, #397, #398, #418, #431, #441)", () => {
  it("#396 preserves raw high-byte UTF-16BE Korean strings and literal newlines/% across optimize and PDF/A", () => {
    // Raw Latin-1 literal bytes containing 0x80..0x9F (Windows-1252 trap) plus Korean UTF-16BE BOM "\uFEFF한글"
    const rawUtf16 = "\xFE\xFF\xD5\x5C\xAE\x00";
    const trickyLiteral = "Line1\n%NotAComment\nLine3";
    const pdf = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
        "4 0 obj\n<< /Length 4 >>\nstream\nq Q\nendstream\nendobj\n",
        "5 0 obj\n<< /Type /Outlines /First 6 0 R /Last 6 0 R /Count 1 >>\nendobj\n",
        `6 0 obj\n<< /Title (${rawUtf16}) /Parent 5 0 R /A << /S /URI /URI (${trickyLiteral}) >> >>\nendobj\n`,
        `7 0 obj\n<< /Title (${rawUtf16}) /Author (Vellum) >>\nendobj\n`,
      ],
      " /Info 7 0 R",
    );

    const opt = optimizePdfBytes(pdf);
    const optText = decodeRawLatin1(opt.bytes);
    expect(optText).toContain(`(${rawUtf16})`);
    expect(optText).toContain(`(${trickyLiteral})`);

    const pdfa = convertToPdfA2b(pdf);
    const pdfaText = decodeRawLatin1(pdfa.bytes);
    expect(pdfaText).toContain(`(${rawUtf16})`);
    expect(pdfaText).toContain(`(${trickyLiteral})`);
  });

  it("#397 preserves /ID and /Encrypt when optimizing encrypted-sample.pdf and rejects missing /ID", () => {
    const origText = decodeRawLatin1(ENCRYPTED_FIXTURE);
    expect(origText).toContain("/Encrypt");
    expect(origText).toContain("/ID");

    const opt = optimizePdfBytes(ENCRYPTED_FIXTURE);
    const optText = decodeRawLatin1(opt.bytes);
    expect(optText).toContain("/Encrypt ");
    expect(optText).toContain("/ID [");

    const noIdEncrypted = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n",
        "3 0 obj\n<< /Filter /Standard /V 2 /R 3 /Length 128 >>\nendobj\n",
      ],
      " /Encrypt 3 0 R",
    );
    expect(() => optimizePdfBytes(noIdEncrypted)).toThrowError(/\/ID/);
  });

  it("#398 rejects encrypted-sample.pdf in convertToPdfA2b", () => {
    expect(() => convertToPdfA2b(ENCRYPTED_FIXTURE)).toThrowError(/encrypted PDF/);
  });

  it("#418 strips nested /JavaScript without breaking catalog, flags unembedded Helvetica, and emits valid ICC", () => {
    const nestedJsPdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /JavaScript << /Names [(a) << /S /JavaScript /JS (app.alert(1)) >>] >> /EmbeddedFiles 5 0 R >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> >>\nendobj\n",
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
      "5 0 obj\n<< /Names [] >>\nendobj\n",
    ]);

    const res = convertToPdfA2b(nestedJsPdf);
    const outText = decodeRawLatin1(res.bytes);
    expect(outText).toContain("/Names <<  /EmbeddedFiles 5 0 R >>");
    expect(outText).not.toContain("/JavaScript");
    expect(outText).not.toContain("/JS (");
    // Unembedded Helvetica font must fail PDF/A compliance
    expect(res.report.isPdfaCompliant).toBe(false);
    expect(res.report.fontDescriptorCount).toBe(1);
    expect(res.report.embeddedFontCount).toBe(0);
    expect(res.report.issues.some((i) => i.code === "PDFA_UNEMBEDDED_FONT")).toBe(true);

    const icc = buildValidSrgbIccProfile();
    const view = new DataView(icc.buffer);
    expect(icc.byteLength).toBeGreaterThan(128);
    expect(view.getUint32(0, false)).toBe(icc.byteLength);
    expect(decodeRawLatin1(icc.subarray(36, 40))).toBe("acsp");
    expect(view.getUint32(128, false)).toBe(9);
  });

  it("#431 offload ops read live saved document bytes instead of stale initial open buffer", () => {
    const staleTwoPage = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
      "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
    ]);
    const liveOnePage = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
    ]);

    const heap = new Uint8Array(4096);
    const i32 = new Int32Array(heap.buffer);
    let savedCb: ((pThis: number, pData: number, size: number) => number) | null = null;
    const runtime = {
      getCore: () => null,
      readDocBytes: vi.fn(() => staleTwoPage),
      requireDoc: () => ({
        docHandle: 1,
        pageCount: 1,
        pages: [],
        // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
        pdfium: {
          HEAPU8: heap,
          HEAP32: i32,
          _malloc: () => 16,
          _free: () => {},
          addFunction: (fn: typeof savedCb) => {
            savedCb = fn;
            return 99;
          },
          removeFunction: () => {},
          _FPDF_SaveAsCopy: () => {
            heap.set(liveOnePage, 64);
            savedCb?.(0, 64, liveOnePage.byteLength);
            return 1;
          },
        },
        // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
      }),
    } as unknown as PdfiumRuntime;

    const posted: unknown[] = [];
    const post = (msg: unknown) => posted.push(msg);
    handlePdfWorkerOffloadOp(runtime, { id: 1, type: "optimizeDocument" }, post);
    handlePdfWorkerOffloadOp(runtime, { id: 2, type: "convertToPdfA2b" }, post);

    const optMsg = posted[0] as { pdfBytes: ArrayBuffer };
    const pdfaMsg = posted[1] as { pdfBytes: ArrayBuffer };
    expect(decodeRawLatin1(new Uint8Array(optMsg.pdfBytes))).toContain("/Count 1");
    expect(decodeRawLatin1(new Uint8Array(pdfaMsg.pdfBytes))).toContain("/Count 1");
    expect(runtime.readDocBytes).not.toHaveBeenCalled();
  });

  it("#441 follows /FontDescriptor indirect reference once without double-counting embedded font", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OutputIntents [ << /S /GTS_PDFA1 >> ] /Metadata 6 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> >>\nendobj\n",
      "4 0 obj\n<< /Type /Font /Subtype /TrueType /BaseFont /NotoSansKR /FontDescriptor 5 0 R >>\nendobj\n",
      "5 0 obj\n<< /Type /FontDescriptor /FontName /NotoSansKR /FontFile2 7 0 R >>\nendobj\n",
      "6 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n<x:xmpmeta><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x:xmpmeta>\nendstream\nendobj\n",
      "7 0 obj\n<< /Length 4 >>\nstream\nfont\nendstream\nendobj\n",
    ]);

    const report = validatePdfCompliance(pdf);
    expect(report.fontDescriptorCount).toBe(1);
    expect(report.embeddedFontCount).toBe(1);
    expect(report.isPdfaCompliant).toBe(true);
    expect(report.issues.some((i) => i.code === "PDFA_UNEMBEDDED_FONT")).toBe(false);
  });
});
