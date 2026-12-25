import { describe, expect, it } from "vitest";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import {
  convertPdfColorSpace,
  convertToPdfA3b,
  flattenPdfTransparency,
} from "../src/pdf-flatten-colors.js";
import { auditPdfTransparency } from "../src/pdf-ua-tagger.js";

function buildColorTransparencyPdf(): Uint8Array {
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
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /ExtGState << /GS1 5 0 R >> >> /Contents 4 0 R >>",
  );
  const content =
    "q /GS1 gs 0.8 0.2 0.1 rg 100 500 200 120 re f 0.1 0.4 0.9 RG 100 400 m 300 400 l S Q";
  add(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  add(5, "<< /Type /ExtGState /ca 0.5 /CA 0.6 /BM /Multiply >>");
  const xrefOff = cur;
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(`${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cur);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("Phase 35.2 — Transparency flattening, colorspace conversion & PDF/A-3b", () => {
  it("preserves non-compositable transparency entries and reports warnings (#798)", () => {
    const src = buildColorTransparencyPdf();
    expect(auditPdfTransparency(src).length).toBeGreaterThanOrEqual(2);
    const flat = flattenPdfTransparency(src);
    expect(flat.flattenedCount).toBe(0);
    expect(flat.remainingFindings).toBeGreaterThanOrEqual(2);
    expect(flat.warnings.length).toBeGreaterThan(0);
  });

  it("converts RGB operators to Grayscale and CMYK", () => {
    const src = buildColorTransparencyPdf();
    const gray = convertPdfColorSpace(src, "grayscale");
    expect(gray.convertedOperatorCount).toBe(2);
    const grayText = new TextDecoder("utf-8").decode(gray.bytes);
    expect(grayText).toMatch(/0\.320 g/);
    expect(grayText).toMatch(/0\.372 G/);

    const cmyk = convertPdfColorSpace(src, "cmyk");
    expect(cmyk.convertedOperatorCount).toBe(2);
    expect(new TextDecoder("utf-8").decode(cmyk.bytes)).toMatch(
      /\d+\.\d{3} \d+\.\d{3} \d+\.\d{3} \d+\.\d{3} k/,
    );
  });

  it("creates PDF/A-3b with embedded Associated File readable by extractPdfAttachments", async () => {
    const src = buildColorTransparencyPdf();
    const xml = new TextEncoder().encode("<invoice><total>150000</total></invoice>");
    const res = convertToPdfA3b(src, {
      title: "Invoice PDF/A-3b",
      attachments: [
        {
          fileName: "invoice.xml",
          mimeType: "application/xml",
          relationship: "Alternative",
          bytes: xml,
        },
      ],
    });
    expect(res.part).toBe("3");
    expect(res.report.pdfaPart).toBe("3");
    expect(res.report.pdfaConformance).toBe("B");
    expect(res.attachmentCount).toBe(1);
    const atts = await extractPdfAttachments(res.bytes);
    expect(atts.map((a) => a.fileName)).toContain("invoice.xml");
  });
});
