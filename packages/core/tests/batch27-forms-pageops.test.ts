import { describe, expect, it } from "vitest";
import {
  afNumberFormat,
  afPercentFormat,
  afSimpleCalculate,
  evaluateFormCalculations,
} from "../src/acroform-js.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { pruneOrphanAcroFormFields } from "../src/worker/pdf-form-prune.js";
import { ensureAcroFormInPdf } from "../src/worker/pdf-merge-meta.js";

function encodeUtf16BeHex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function buildPdfFromObjects(objs: string[]): Uint8Array {
  const header = "%PDF-1.4\n";
  const parts = [header];
  const offsets: number[] = [0];
  let cursor = header.length;
  objs.forEach((body, idx) => {
    const n = idx + 1;
    offsets[n] = cursor;
    const chunk = `${n} 0 obj\n${body}\nendobj\n`;
    parts.push(chunk);
    cursor += chunk.length;
  });
  const xrefOff = cursor;
  parts.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objs.length; i++) {
    parts.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`);
  return encodeRawLatin1(parts.join(""));
}

describe("Batch 27 — AcroForm parsing, radio extract/merge, and delete-page pruning (#649, #658, #659)", () => {
  it("#649 accepts leading-zero 3-decimal numbers like 0.125 and formatted 1,234 while rejecting ambiguous 1.234", () => {
    const res = evaluateFormCalculations(
      [{ name: "tax", calculate: "rate * amt", format: "AFNumber_Format(2, 0, 0, 0, '', true)" }],
      { rate: "0.125", amt: "1000" },
    );
    expect(res.errors).toEqual({});
    expect(res.values.tax).toBe(125);
    expect(res.formatted.tax).toBe("125.00");

    expect(afSimpleCalculate("SUM", ["a", "b"], { a: "0.125", b: "2" })).toBeCloseTo(2.125, 6);
    expect(afPercentFormat("0.125", 1, 0)).toBe("12.5%");
    expect(afNumberFormat("1,234", 2, 0)).toBe("1,234.00");

    // Genuinely ambiguous "1.234" without sepStyle must still be rejected
    const amb = evaluateFormCalculations([{ name: "total", calculate: "x * 2" }], { x: "1.234" });
    expect(amb.errors.total).toMatch(/Invalid numeric value/);
  });

  it("#658 registers radio parent field roots, appends missing merged fields to existing /AcroForm, and disambiguates Korean hex names", () => {
    // 1. Radio group whose widgets inherit /T, /FT /Btn, /V from parent obj 5 (no /AcroForm yet)
    const radioPdf = buildPdfFromObjects([
      `<< /Type /Catalog /Pages 2 0 R >>`,
      `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
      `<< /Type /Page /Parent 2 0 R /Annots [6 0 R 7 0 R] >>`,
      `<< /Length 0 >>\nstream\n\nendstream`,
      `<< /FT /Btn /Ff 49152 /T (g) /V /Opt1 /Kids [6 0 R 7 0 R] >>`,
      `<< /Type /Annot /Subtype /Widget /Parent 5 0 R /Rect [10 10 20 20] >>`,
      `<< /Type /Annot /Subtype /Widget /Parent 5 0 R /Rect [30 10 40 20] >>`,
    ]);
    const radioText = decodeRawLatin1(ensureAcroFormInPdf(radioPdf));
    expect(radioText).toMatch(/\/AcroForm\s*<<\s*\/Fields\s*\[\s*5 0 R\s*\]/);

    // 2. Existing /AcroForm with field 5 only; merged field 6 and duplicate Korean hex fields 7,8
    const koHex = encodeUtf16BeHex("성명");
    const mergedPdf = buildPdfFromObjects([
      `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] /NeedAppearances true >> >>`,
      `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
      `<< /Type /Page /Parent 2 0 R /Annots [5 0 R 6 0 R 7 0 R 8 0 R] >>`,
      `<< /Length 0 >>\nstream\n\nendstream`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /Rect [10 10 50 30] >>`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (b) /Rect [60 10 100 30] >>`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T <${koHex}> /Rect [10 40 50 60] >>`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T <${koHex}> /Rect [60 40 100 60] >>`,
    ]);
    const mergedText = decodeRawLatin1(ensureAcroFormInPdf(mergedPdf));
    expect(mergedText).toMatch(/\/Fields\s*\[[^\]]*5 0 R[^\]]*6 0 R[^\]]*7 0 R[^\]]*8 0 R/);
    expect(mergedText).toContain(`<${encodeUtf16BeHex("성명_2")}>`);
  });

  it("#659 prunes orphaned page fields and values while preserving fields on surviving pages", () => {
    // Only page 2 (obj 3) remains live after page 1 was deleted; obj 5 was on deleted page 1.
    // Shared parent field obj 6 has dead kid obj 7 (deleted page) and live kid obj 8 (live page 2).
    const afterDelete = buildPdfFromObjects([
      `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R] >> >>`,
      `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
      `<< /Type /Page /Parent 2 0 R /Annots [8 0 R] >>`,
      `<< /Length 0 >>\nstream\n\nendstream`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (secret) /V (FIELDVAL) /Rect [10 10 100 30] >>`,
      `<< /FT /Tx /T (shared) /V (KEEPME) /Kids [7 0 R 8 0 R] >>`,
      `<< /Type /Annot /Subtype /Widget /Parent 6 0 R /Rect [10 40 100 60] >>`,
      `<< /Type /Annot /Subtype /Widget /Parent 6 0 R /Rect [10 70 100 90] >>`,
    ]);
    const prunedText = decodeRawLatin1(pruneOrphanAcroFormFields(afterDelete));
    expect(prunedText).not.toContain("FIELDVAL");
    expect(prunedText).not.toMatch(/\/Fields\s*\[\s*5 0 R/);
    expect(prunedText).toContain("KEEPME");
    expect(prunedText).toMatch(/\/Kids\s*\[\s*8 0 R\s*\]/);
    expect(prunedText).toMatch(/\/Fields\s*\[\s*6 0 R\s*\]/);
  });
});
