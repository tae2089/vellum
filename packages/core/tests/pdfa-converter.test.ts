import { describe, expect, it } from "vitest";
import { validatePdfCompliance } from "../src/compliance.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";

function makeMinimalPdf(opts?: { encrypt?: boolean; javascript?: boolean }): Uint8Array {
  const catalogExtra = opts?.javascript
    ? " /OpenAction << /S /JavaScript /JS (app.alert('xss')) >>"
    : "";
  const objs = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>\nendobj\n`,
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello PDF/A) Tj ET\nendstream\nendobj\n",
  ];
  if (opts?.encrypt) {
    objs.push("5 0 obj\n<< /Filter /Standard /V 2 /R 3 /Length 128 >>\nendobj\n");
  }
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  const encryptRef = opts?.encrypt ? " /Encrypt 5 0 R" : "";
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R${encryptRef} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("Slice 29.1 PDF/A-2b converter (#353)", () => {
  it("injects XMP pdfaid:2B, sRGB OutputIntents, MarkInfo, and Lang", () => {
    const result = convertToPdfA2b(makeMinimalPdf(), {
      language: "ko-KR",
      title: "보관 문서",
    });
    const text = new TextDecoder("latin1").decode(result.bytes);
    expect(result.part).toBe("2");
    expect(result.conformance).toBe("B");
    expect(result.language).toBe("ko-KR");
    expect(text).toContain("%PDF-1.7");
    expect(text).toContain('pdfaid:part="2"');
    expect(text).toContain('pdfaid:conformance="B"');
    expect(text).toContain("/S /GTS_PDFA1");
    expect(text).toContain("/OutputConditionIdentifier (sRGB IEC61966-2.1)");
    expect(text).not.toContain("/MarkInfo << /Marked true >>");
    expect(text).toContain("/Lang (ko-KR)");

    const report = validatePdfCompliance(result.bytes);
    expect(report.isPdfaCompliant).toBe(true);
    expect(report.pdfaPart).toBe("2");
    expect(report.pdfaConformance).toBe("B");
    expect(report.hasXmpMetadata).toBe(true);
    expect(report.hasOutputIntents).toBe(true);
    expect(report.isMarked).toBe(false);
    expect(report.hasDocumentLang).toBe(true);
  });

  it("strips JavaScript actions during conversion", () => {
    const result = convertToPdfA2b(makeMinimalPdf({ javascript: true }), {
      ensureStructTree: true,
    });
    const text = new TextDecoder("latin1").decode(result.bytes);
    expect(result.strippedEncrypt).toBe(false);
    expect(result.strippedActionsCount).toBeGreaterThanOrEqual(1);
    expect(text).not.toContain("/JavaScript");
    expect(text).not.toContain("/JS (");
    expect(result.report.isPdfaCompliant).toBe(true);
    expect(result.report.isPdfuaCompliant).toBe(true);
    expect(result.report.isMarked).toBe(true);
  });

  it("rejects encrypted PDFs instead of stripping /Encrypt without decryption (#398)", () => {
    expect(() => convertToPdfA2b(makeMinimalPdf({ encrypt: true }))).toThrowError(/encrypted PDF/);
  });

  it("rejects non-PDF input bytes", () => {
    expect(() => convertToPdfA2b(new TextEncoder().encode("not a pdf"))).toThrow();
  });
});
