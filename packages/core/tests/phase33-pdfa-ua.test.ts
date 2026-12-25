import { describe, expect, it } from "vitest";
import { validatePdfCompliance } from "../src/compliance.js";
import { auditPdfTransparency, tagPdfForPdfUa } from "../src/pdf-ua-tagger.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";

function buildTestPdf(extraObjects: string[] = []): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cur = 0;
  const push = (b: Uint8Array) => {
    parts.push(b);
    cur += b.byteLength;
  };
  push(enc("%PDF-1.4\n"));
  const add = (id: number, body: string) => {
    offsets[id] = cur;
    push(enc(`${id} 0 obj\n${body}\nendobj\n`));
  };
  add(1, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(
    3,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
  );
  const content = "BT /F1 16 Tf 72 700 Td (PDF/A & PDF/UA Compliance Demo) Tj ET";
  add(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  add(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  extraObjects.forEach((body, idx) => {
    add(6 + idx, body);
  });
  const size = 6 + extraObjects.length;
  const xrefOff = cur;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let i = 1; i < size; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(`${xref}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cur);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("Phase 33.3 — PDF/A font embedding, transparency audit & PDF/UA tags", () => {
  it("audits transparency operators and ignores safe defaults", () => {
    const pdf = buildTestPdf([
      "<< /Type /ExtGState /ca 0.5 /BM /Multiply >>",
      "<< /Type /ExtGState /ca 1 /BM /Normal /SMask /None >>",
      "<< /Type /Group /S /Transparency >>",
      "<< /Type /XObject /Subtype /Image /SMask 10 0 R >>",
    ]);
    const findings = auditPdfTransparency(pdf);
    expect(findings.map((f) => f.kind).sort()).toEqual([
      "alpha-fill",
      "blend-mode",
      "smask",
      "transparency-group",
    ]);
  });

  it("produces both PDF/A-2b and PDF/UA-1 compliant output with embedded font stream and structure tags", () => {
    const src = buildTestPdf();
    const fakeTtf = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x10]);
    const pdfa = convertToPdfA2b(src, {
      title: "Vellum Accessibility Report",
      language: "ko-KR",
      embedFontBytes: fakeTtf,
    });
    expect(pdfa.embeddedFallbackFontCount).toBe(1);
    expect(pdfa.report.isPdfaCompliant).toBe(true);
    expect(pdfa.report.embeddedFontCount).toBe(1);

    const dual = tagPdfForPdfUa(pdfa.bytes, {
      lang: "ko-KR",
      title: "Vellum Accessibility Report",
      paragraphs: ["문서 개요", "접근성 준수 항목"],
      figures: [{ alt: "Vellum logo" }],
    });
    const finalReport = validatePdfCompliance(dual);
    expect(finalReport.isPdfaCompliant).toBe(true);
    expect(finalReport.isPdfuaCompliant).toBe(true);
    expect(finalReport.hasStructTreeRoot).toBe(true);
    expect(finalReport.isMarked).toBe(true);
    expect(finalReport.hasDocumentLang).toBe(true);
    expect(finalReport.figureCount).toBe(1);
    expect(finalReport.figureMissingAltCount).toBe(0);
  });
});
