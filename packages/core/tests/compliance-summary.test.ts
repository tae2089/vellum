import { describe, expect, it } from "vitest";
import {
  type PdfComplianceReport,
  summarizePdfCompliance,
  validatePdfCompliance,
} from "../src/index.js";

const codes = [
  "PDFA_XMP",
  "PDFA_ID",
  "PDFA_OUTPUT_INTENTS",
  "PDFA_FONT_EMBEDDING",
  "PDFUA_STRUCTURE",
  "PDFUA_MARKED",
  "PDFUA_LANGUAGE",
  "PDFUA_FIGURE_ALT",
] as const;

type Code = (typeof codes)[number];
type Status = "pass" | "fail" | "not-applicable" | "unknown";
const marker = "synthetic-private-value";

function complete(): PdfComplianceReport {
  return {
    isPdfaCompliant: true,
    isPdfuaCompliant: true,
    hasXmpMetadata: true,
    pdfaPart: "2",
    pdfaConformance: "B",
    hasOutputIntents: true,
    fontDescriptorCount: 2,
    embeddedFontCount: 2,
    hasStructTreeRoot: true,
    isMarked: true,
    hasDocumentLang: true,
    figureCount: 2,
    figureMissingAltCount: 0,
    issues: [],
  };
}

function checkSummary(
  report: Partial<PdfComplianceReport>,
  baseline: Status,
  overrides: [Code, Status][],
  [pdfa, pdfua, overall]: [Status, Status, Status],
) {
  const before = JSON.stringify(report);
  const summary = summarizePdfCompliance(report);
  expect(JSON.stringify(report) === before).toBe(true);
  // Assert that private source values were omitted before comparing any objects.
  expect(JSON.stringify(summary).includes(marker)).toBe(false);
  expect(Object.keys(summary).sort()).toEqual(["checks", "counts", "overall", "pdfa", "pdfua"]);
  expect(summary.checks.length).toBe(codes.length);
  const counts = { pass: 0, fail: 0, "not-applicable": 0, unknown: 0 };
  const expected = new Map(overrides);
  for (const code of codes) {
    const status = expected.get(code) ?? baseline;
    const row = summary.checks.find((item) => item.code === code);
    expect(row).toStrictEqual({ code, status });
    counts[status]++;
  }
  expect(summary.counts).toStrictEqual(counts);
  expect([summary.pdfa, summary.pdfua, summary.overall]).toEqual([pdfa, pdfua, overall]);
}

function validateWithXmp(id: string) {
  const xml = `<x:xmpmeta>${id}</x:xmpmeta>`;
  return validatePdfCompliance(
    new TextEncoder().encode(`%PDF-1.7
1 0 obj << /Type /Catalog /Lang (ko-KR) /MarkInfo << /Marked true >> /StructTreeRoot 2 0 R /OutputIntents [ << /S /GTS_PDFA1 >> ] /Metadata 3 0 R >> endobj
2 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (Chart) >> ] >> endobj
3 0 obj << /Type /Metadata /Subtype /XML /Length ${xml.length} >>
stream
${xml}
endstream
endobj
4 0 obj << /Type /FontDescriptor /FontFile2 5 0 R >> endobj
5 0 obj << /Length 1 >>
stream
0
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`),
  );
}

describe("PDF compliance summary (#1148)", () => {
  it("summarizes all eight checks without changing the existing TypeScript validator report", () => {
    const report = validateWithXmp(
      "<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>",
    );
    expect(report).toStrictEqual({
      ...complete(),
      fontDescriptorCount: 1,
      embeddedFontCount: 1,
      figureCount: 1,
    });
    Object.freeze(report.issues);
    checkSummary(Object.freeze(report), "pass", [], ["pass", "pass", "pass"]);
  });

  it("distinguishes a reported missing PDF/A ID from an unreported ID", () => {
    const report = validateWithXmp("");
    expect(report.pdfaPart).toBeUndefined();
    expect(report.pdfaConformance).toBeUndefined();
    expect(report.issues.map(({ code }) => code)).toEqual(["PDFA_MISSING_ID"]);
    checkSummary(report, "pass", [["PDFA_ID", "fail"]], ["fail", "pass", "fail"]);
    checkSummary(
      { ...report, issues: [] },
      "pass",
      [["PDFA_ID", "unknown"]],
      ["unknown", "pass", "unknown"],
    );
  });

  it("classifies negative findings from the TypeScript validator as failures", () => {
    const report = validatePdfCompliance(
      new TextEncoder().encode(`%PDF-1.7
1 0 obj << /Type /Catalog /MarkInfo << /Marked false >> >> endobj
2 0 obj << /Type /FontDescriptor /FontName /Helvetica >> endobj
3 0 obj << /S /Figure >> endobj
trailer << /Root 1 0 R >>
%%EOF`),
    );
    expect(report.issues.length).toBe(8);
    checkSummary(report, "fail", [], ["fail", "fail", "fail"]);
  });

  it("marks all checks unknown when the validator finds no readable objects", () => {
    const report = validatePdfCompliance(new TextEncoder().encode("%PDF-1.7\n%%EOF"));
    expect(report.issues.length).toBeGreaterThan(0);
    checkSummary(report, "unknown", [], ["unknown", "unknown", "unknown"]);
  });

  it("treats zero totals and zero secondary counts as not applicable", () => {
    const report = { ...complete(), fontDescriptorCount: 0, embeddedFontCount: 0, figureCount: 0 };
    checkSummary(
      report,
      "pass",
      [
        ["PDFA_FONT_EMBEDDING", "not-applicable"],
        ["PDFUA_FIGURE_ALT", "not-applicable"],
      ],
      ["pass", "pass", "pass"],
    );
  });

  it("does not treat incomplete font and figure counts as zero", () => {
    checkSummary(
      { fontDescriptorCount: 0, figureMissingAltCount: 0 },
      "unknown",
      [],
      ["unknown", "unknown", "unknown"],
    );
    checkSummary(
      { embeddedFontCount: 0, figureCount: 0 },
      "unknown",
      [],
      ["unknown", "unknown", "unknown"],
    );
  });

  it.each([-1, 0.5, 3, Number.NaN])("rejects inconsistent secondary counts (%s)", (value) => {
    checkSummary(
      { ...complete(), embeddedFontCount: value, figureMissingAltCount: value },
      "pass",
      [
        ["PDFA_FONT_EMBEDDING", "unknown"],
        ["PDFUA_FIGURE_ALT", "unknown"],
      ],
      ["unknown", "unknown", "unknown"],
    );
  });

  it("does not infer any individual check from old aggregate booleans alone", () => {
    for (const report of [
      {},
      { isPdfaCompliant: true, isPdfuaCompliant: true },
      { isPdfaCompliant: false, isPdfuaCompliant: false },
    ]) {
      checkSummary(report, "unknown", [], ["unknown", "unknown", "unknown"]);
    }
  });

  it("avoids declaring a profile passed when a legacy failure has no matching finding", () => {
    checkSummary(
      { ...complete(), isPdfaCompliant: false },
      "pass",
      [],
      ["unknown", "pass", "unknown"],
    );
  });

  it("keeps known checks on a partial report and ranks failure ahead of unknown", () => {
    checkSummary(
      { hasXmpMetadata: true, pdfaPart: "2", hasOutputIntents: false, hasStructTreeRoot: true },
      "unknown",
      [
        ["PDFA_XMP", "pass"],
        ["PDFA_OUTPUT_INTENTS", "fail"],
        ["PDFUA_STRUCTURE", "pass"],
      ],
      ["fail", "unknown", "fail"],
    );
  });

  it("counts failed font and figure checks once each, regardless of the number of findings", () => {
    checkSummary(
      { ...complete(), fontDescriptorCount: 5, embeddedFontCount: 1, figureMissingAltCount: 2 },
      "pass",
      [
        ["PDFA_FONT_EMBEDDING", "fail"],
        ["PDFUA_FIGURE_ALT", "fail"],
      ],
      ["fail", "fail", "fail"],
    );
  });

  it.each(codes)("marks just %s unknown if it could not be evaluated", (code) => {
    const report = { ...complete(), unavailableChecks: [code] };
    checkSummary(
      report,
      "pass",
      [[code, "unknown"]],
      code.startsWith("PDFA_") ? ["unknown", "pass", "unknown"] : ["pass", "unknown", "unknown"],
    );
  });

  it("overrides failures and absent targets without duplicating checks or masking another failure", () => {
    checkSummary(
      {
        ...validateWithXmp(""),
        hasDocumentLang: false,
        isMarked: false,
        figureCount: 0,
        unavailableChecks: ["PDFA_ID", "PDFUA_MARKED", "PDFUA_FIGURE_ALT", "PDFA_ID"],
      },
      "pass",
      [
        ["PDFA_ID", "unknown"],
        ["PDFUA_MARKED", "unknown"],
        ["PDFUA_FIGURE_ALT", "unknown"],
        ["PDFUA_LANGUAGE", "fail"],
      ],
      ["unknown", "fail", "fail"],
    );
  });

  it("publishes only the fixed check codes, statuses, aggregate results and counts", () => {
    const report = {
      ...complete(),
      fileName: marker,
      title: marker,
      pdfaPart: marker,
      pdfaConformance: marker,
      unavailableChecks: ["PDFA_ID"] as const,
      issues: [{ profile: "pdf-ua", severity: "warning", code: marker, message: marker } as const],
    };
    checkSummary(report, "pass", [["PDFA_ID", "unknown"]], ["unknown", "pass", "unknown"]);
  });
});
