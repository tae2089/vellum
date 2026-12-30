import { describe, expect, it } from "vitest";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  pdfHasAcroFormXfa,
  pdfHasSignatureByteRange,
  resolveLatestPdfTrailer,
} from "../src/pdf-trailer-resolve.js";

function buildClassicPdf(objs: string[], rootRef = "1 0 R"): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${rootRef} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

describe("structural PDF trailer and feature detection (#4048)", () => {
  it("ignores /ByteRange and /XFA inside literal strings and comments", () => {
    const pdf = buildClassicPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>",
      "<< /Length 48 >>\nstream\n% /ByteRange [0 1 2 3] /XFA\n(text /ByteRange)\nendstream",
    ]);
    expect(pdfHasSignatureByteRange(pdf)).toBe(false);
    expect(pdfHasAcroFormXfa(pdf)).toBe(false);
  });

  it("detects real signature /ByteRange and /AcroForm /XFA structurally", () => {
    const signed = buildClassicPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] /XFA 4 0 R >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
      "<< /Type /Sig /ByteRange [0 10 20 30] /Contents <00> >>",
    ]);
    expect(pdfHasSignatureByteRange(signed)).toBe(true);
    expect(pdfHasAcroFormXfa(signed)).toBe(true);
  });

  it("resolves the latest /Root across incremental updates with non-zero generation", () => {
    const base = buildClassicPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [] /Count 0 >>",
    ]);
    const inc =
      "\n3 2 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      `xref\n3 1\n${String(base.byteLength + 1).padStart(10, "0")} 00002 n \n` +
      `trailer\n<< /Size 4 /Root 3 2 R /Prev 0 >>\nstartxref\n${base.byteLength + 50}\n%%EOF\n`;
    const merged = new Uint8Array(base.byteLength + inc.length);
    merged.set(base);
    merged.set(encodeRawLatin1(inc), base.byteLength);
    expect(resolveLatestPdfTrailer(merged)?.rootRef).toBe("3 2 R");
    expect(resolveLatestPdfTrailer(merged)?.rootObjNum).toBe(3);
  });

  it("resolves /Root and /Encrypt from PDF 1.5+ /Type /XRef stream", () => {
    const pdf = encodeRawLatin1(
      "%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
        "3 0 obj\n<< /Type /XRef /Size 4 /Root 1 0 R /Encrypt 4 0 R /W [1 2 1] /Length 4 >>\nstream\n\x00\x00\x00\x00\nendstream\nendobj\n" +
        "startxref\n56\n%%EOF\n",
    );
    const tr = resolveLatestPdfTrailer(pdf);
    expect(tr?.rootObjNum).toBe(1);
    expect(tr?.encrypted).toBe(true);
  });
});
