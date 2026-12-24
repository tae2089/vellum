import { describe, expect, it } from "vitest";
import { validatePdfCompliance } from "../src/compliance.js";

const encoder = new TextEncoder();

describe("validatePdfCompliance", () => {
  it("reports compliant PDF/A and PDF/UA documents", () => {
    const pdf = encoder.encode(`%PDF-1.7
1 0 obj << /Type /Catalog /Lang (ko-KR) /MarkInfo << /Marked true >> /StructTreeRoot 2 0 R /OutputIntents [ << /S /GTS_PDFA1 >> ] >> endobj
2 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (Chart) >> ] >> endobj
<x:xmpmeta><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x:xmpmeta>
4 0 obj << /Type /FontDescriptor /FontFile2 5 0 R >> endobj
%%EOF`);
    const report = validatePdfCompliance(pdf);
    expect(report.isPdfaCompliant).toBe(true);
    expect(report.isPdfuaCompliant).toBe(true);
    expect(report.pdfaPart).toBe("2");
    expect(report.pdfaConformance).toBe("B");
    expect(report.embeddedFontCount).toBe(1);
    expect(report.figureMissingAltCount).toBe(0);
    expect(report.issues).toEqual([]);
  });

  it("flags missing PDF/A metadata, unembedded fonts, and PDF/UA accessibility issues", () => {
    const pdf = encoder.encode(`%PDF-1.7
1 0 obj << /Type /Catalog /MarkInfo << /Marked false >> >> endobj
2 0 obj << /Type /FontDescriptor /FontName /Helvetica >> endobj
3 0 obj << /S /Figure >> endobj
%%EOF`);
    const report = validatePdfCompliance(pdf);
    expect(report.isPdfaCompliant).toBe(false);
    expect(report.isPdfuaCompliant).toBe(false);
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain("PDFA_MISSING_XMP");
    expect(codes).toContain("PDFA_MISSING_ID");
    expect(codes).toContain("PDFA_MISSING_OUTPUT_INTENTS");
    expect(codes).toContain("PDFA_UNEMBEDDED_FONT");
    expect(codes).toContain("PDFUA_MISSING_STRUCT_TREE");
    expect(codes).toContain("PDFUA_NOT_MARKED");
    expect(codes).toContain("PDFUA_MISSING_LANG");
    expect(codes).toContain("PDFUA_FIGURE_MISSING_ALT");
  });
});
