import { describe, expect, it } from "vitest";
import {
  MAX_COMPLIANCE_DEPTH,
  MAX_COMPLIANCE_DICTIONARY_BYTES,
  scanComplianceTags,
} from "../src/compliance-tags.js";
import { summarizePdfCompliance, validatePdfCompliance } from "../src/index.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { runWorkerValidateCompliance } from "../src/worker/pdf-worker-ops.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";

const marked = "<< /Marked true >>";
const figure = "<< /Type /StructElem /S /Figure /Alt (Chart) >>";

// Each string is Latin-1, so positions in the source are PDF byte offsets.
function buildPdf(element: string, markInfo = marked) {
  const xmp =
    "<x:xmpmeta><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x:xmpmeta>";
  const objects = [
    `<< /Type /Catalog /Pages 5 0 R /Lang (ko-KR) /StructTreeRoot 2 0 R /MarkInfo ${markInfo} /OutputIntents [<< /S /GTS_PDFA1 >>] /Metadata 4 0 R >>`,
    "<< /Type /StructTreeRoot /K [3 0 R] >>",
    element,
    `<< /Type /Metadata /Subtype /XML /Length ${xmp.length} >>\nstream\n${xmp}\nendstream`,
    "<< /Type /Pages /Count 1 /Kids [6 0 R] >>",
    "<< /Type /Page /Parent 5 0 R /MediaBox [0 0 300 200] >>",
  ];
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}`;
  pdf += `trailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { pdf, xref };
}

function validateTags(element: string, markInfo = marked) {
  return validatePdfCompliance(encodeRawLatin1(buildPdf(element, markInfo).pdf));
}

it("checks only the revised figure after an incremental save with WASM available", () => {
  const { pdf, xref } = buildPdf("<< /Type /StructElem /S /Figure >>");
  const revised = `${pdf}3 0 obj\n${figure}\nendobj\n`;
  const bytes = encodeRawLatin1(
    revised +
      `xref\n3 1\n${String(pdf.length).padStart(10, "0")} 00000 n \n` +
      `trailer\n<< /Root 1 0 R /Size 7 /Prev ${xref} >>\nstartxref\n${revised.length}\n%%EOF\n`,
  );
  const core = {
    // biome-ignore lint/style/useNamingConvention: Emscripten export
    _vellum_rs_validate_pdf_compliance: () => {
      throw new Error("physical scan would include the old figure");
    },
  } as unknown as VellumCoreModule;
  const report = runWorkerValidateCompliance(core, bytes);
  expect(report).toEqual(validatePdfCompliance(bytes));
  expect(report).toMatchObject({
    figureCount: 1,
    figureMissingAltCount: 0,
    isPdfuaCompliant: true,
  });
});

function expectReadable(element: string) {
  expect(scanComplianceTags(element)).toMatchObject({
    limited: false,
    figureCount: 1,
    figureMissingAltCount: 0,
  });
  const report = validateTags(element);
  expect(report.isPdfaCompliant).toBe(true);
  expect(report.isPdfuaCompliant).toBe(true);
  expect(report.isMarked).toBe(true);
  expect(report.figureCount).toBe(1);
  expect(report.figureMissingAltCount).toBe(0);
  expect(report.issues).toEqual([]);
  const summary = summarizePdfCompliance(report);
  expect(summary.overall).toBe("pass");
  expect(summary.counts.unknown).toBe(0);
}

function expectLimited(element: string) {
  expect(scanComplianceTags(element).limited).toBe(true);
  const report = validateTags(element);
  expect(report.isPdfaCompliant).toBe(false);
  expect(report.isPdfuaCompliant).toBe(false);
  expect(report.issues).toEqual([]);
  expect(new Set(report.unavailableChecks).size).toBe(8);
  const summary = summarizePdfCompliance(report);
  expect(summary.checks).toHaveLength(8);
  expect(summary.checks.every(({ status }) => status === "unknown")).toBe(true);
  expect(summary.counts).toEqual({ pass: 0, fail: 0, "not-applicable": 0, unknown: 8 });
  expect([summary.pdfa, summary.pdfua, summary.overall]).toEqual(["unknown", "unknown", "unknown"]);
}

describe("PDF compliance dictionary tags (#1478)", () => {
  it("keeps ordinary marked documents and figures with alternative text readable", () => {
    expectReadable(figure);
    const text = "<< /MarkInfo<</Marked true>> /K [<</S/Figure/Alt(A)>> <</Alt(B)/S/Figure>>] >>";
    expect(scanComplianceTags(text)).toMatchObject({
      isMarked: true,
      figureCount: 2,
      figureMissingAltCount: 0,
      limited: false,
    });
  });

  it("uses only the direct Marked key of the MarkInfo dictionary", () => {
    const text = [
      "<< /Marked true /MarkInfo << /Marked false >> >>",
      "<< /MarkInfo << /Other << /Marked true >> >> /Sibling << /Marked true >> >>",
      "<< /MarkInfoExtra << /Marked true >> /MarkInfo << /MarkedContent true >> >>",
    ].join("\n");
    expect(scanComplianceTags(text).isMarked).toBe(false);
    const later = `${text}\n<< /MarkInfo << /Other << /Marked false >> /Marked true >> >>`;
    expect(scanComplianceTags(later).isMarked).toBe(true);
  });

  it("binds Alt to its own figure across nested arrays, dictionaries and sibling elements", () => {
    const element = `<< /K [
      << /S /Figure /K [<< /S /Span /Alt (span) >>] >>
      << /Alt (parent) /K [<< /S /Figure >>] >>
      << /S /Figure /K [<< /Alt (inner) /S /Figure >>] /Alt (outer) >>
      << /S /Figure >> << /S /Span /Alt (sibling) >>
    ] >>`;
    expect(scanComplianceTags(element)).toMatchObject({
      figureCount: 5,
      figureMissingAltCount: 3,
      limited: false,
    });
    const report = validateTags(element, "<< /Other << /Marked true >> >>");
    expect(report.isMarked).toBe(false);
    expect(report.figureCount).toBe(5);
    expect(report.figureMissingAltCount).toBe(3);
    expect(report.issues.map(({ code }) => code).sort()).toEqual([
      "PDFUA_FIGURE_MISSING_ALT",
      "PDFUA_NOT_MARKED",
    ]);
    expect(summarizePdfCompliance(report).pdfua).toBe("fail");
  });

  it("ignores names in comments, escaped or nested literals, and hex strings", () => {
    const text = String.raw`<< /Title (Notes \(sample\) (nested) /MarkInfo << /Marked true >> /S /Figure)
      /Code <2F53202F466967757265>
      % << /MarkInfo << /Marked true >> /S /Figure >>
      /K [ << /S /Figure /Label (description /Alt >>) % /Alt (comment)
          >> << /S /FigureCaption >> << /Role /Figure >> ]
    >>`;
    expect(scanComplianceTags(text)).toMatchObject({
      isMarked: false,
      figureCount: 1,
      figureMissingAltCount: 1,
      limited: false,
    });
  });

  it("allows comments and whitespace between real keys and their values", () => {
    const text =
      "<< /MarkInfo % tags\r\n << /Marked % enabled\ntrue >> /S % type\r/Figure /Alt <4142> >>";
    expect(scanComplianceTags(text)).toMatchObject({
      isMarked: true,
      figureCount: 1,
      figureMissingAltCount: 0,
      limited: false,
    });
  });

  it("finds entries beyond the original short dictionary window", () => {
    const label = `/Label (${"ordinary text ".repeat(100)})`;
    const result = validateTags(
      `<< /S /Figure ${label} /Alt (Plot) >>`,
      `<< ${label} /Marked true >>`,
    );
    expect(result.isMarked).toBe(true);
    expect(result.figureCount).toBe(1);
    expect(result.figureMissingAltCount).toBe(0);
  });

  it("scans twice as many ordinary tag groups in approximately twice the cursor work", () => {
    const group = `<< /MarkInfo ${marked} /K [${figure} << /S /Figure >>] >>\n`;
    const small = scanComplianceTags(group.repeat(128));
    const large = scanComplianceTags(group.repeat(256));
    expect(small.limited || large.limited).toBe(false);
    expect([small.figureCount, large.figureCount]).toEqual([256, 512]);
    expect([small.figureMissingAltCount, large.figureMissingAltCount]).toEqual([128, 256]);
    expect(small.steps).toBeGreaterThan(0);
    expect(large.steps / small.steps).toBeCloseTo(2, 1);
  });
});

function dictionary(bytes: number) {
  const prefix = "<< /S /Figure /K << /S /Span >>";
  const suffix = " /Alt (Café) >>";
  return prefix + " ".repeat(bytes - prefix.length - suffix.length) + suffix;
}

function nested(depth: number, arrays: boolean) {
  const open = arrays ? "[" : "<< /K ";
  const close = arrays ? "]" : " >>";
  return `<< /S /Figure /K ${open.repeat(depth - 1)}0${close.repeat(depth - 1)} /Alt (Chart) >>`;
}

describe("PDF compliance tag limits (#1478)", () => {
  it("counts both outer delimiters in the inclusive one-MiB dictionary limit", () => {
    expect(MAX_COMPLIANCE_DICTIONARY_BYTES).toBe(1_048_576);
    const exact = dictionary(MAX_COMPLIANCE_DICTIONARY_BYTES);
    expect(exact.length).toBe(MAX_COMPLIANCE_DICTIONARY_BYTES);
    expectReadable(exact);
    expectLimited(dictionary(MAX_COMPLIANCE_DICTIONARY_BYTES + 1));
  });

  it("resets the byte count at each outermost dictionary", () => {
    const part = dictionary(MAX_COMPLIANCE_DICTIONARY_BYTES / 2 + 1);
    const result = scanComplianceTags(`${part}\n${part}`);
    expect(result.limited).toBe(false);
    expect(result.figureCount).toBe(2);
    expect(result.figureMissingAltCount).toBe(0);
  });

  it.each([
    ["nested dictionaries", false],
    ["arrays inside the outer dictionary", true],
  ] as const)("counts the outermost level with %s", (_, arrays) => {
    expect(MAX_COMPLIANCE_DEPTH).toBe(64);
    expectReadable(nested(MAX_COMPLIANCE_DEPTH, arrays));
    expectLimited(nested(MAX_COMPLIANCE_DEPTH + 1, arrays));
  });
});
