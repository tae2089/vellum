import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { summarizePdfCompliance, validatePdfCompliance } from "../src/index.js";

function structurePdf(name: string) {
  const path = new URL(`../../../tests/fixtures/structure-${name}.pdf`, import.meta.url);
  return new Uint8Array(readFileSync(path));
}

// Keep the catalog and structure tree readable. Only the figure in object 5
// is unavailable, so ignoring its container would give a misleading zero count.
function unavailableFigure(mode: "unsupported" | "incomplete") {
  const header = "5 0 ";
  const figure = "<< /Type /StructElem /S /Figure /P 4 0 R /Pg 3 0 R /K 0 /Alt (Map) >>";
  const filter = mode === "unsupported" ? "/Filter /ASCIIHexDecode" : "";
  const payload =
    mode === "unsupported" ? `${Buffer.from(header + figure).toString("hex")}>` : header;
  let pdf = "%PDF-1.7\n";
  const row = (type: number, offset: number, index = 0) =>
    String.fromCharCode(type, offset >> 8, offset & 255, index >> 8, index & 255);
  const rows = [row(0, 0, 65535)];
  function add(body: string) {
    const id = rows.length;
    rows.push(row(1, pdf.length));
    pdf += `${id} 0 obj\n${body}\nendobj\n`;
  }
  add(
    "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 4 0 R /Lang (en) /MarkInfo << /Marked true >> >>",
  );
  add("<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
  add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>");
  add("<< /Type /StructTreeRoot /K [5 0 R] >>");
  rows.push(row(2, 6));
  add(
    `<< /Type /ObjStm /N 1 /First ${header.length} ${filter} /Length ${payload.length} >>\nstream\n${payload}\nendstream`,
  );
  const xref = pdf.length;
  const entries = rows.join("") + row(1, xref);
  add(
    `<< /Type /XRef /Root 1 0 R /Size 8 /W [1 2 2] /Length ${entries.length} >>\nstream\n${entries}\nendstream`,
  );
  return new Uint8Array(Buffer.from(`${pdf}startxref\n${xref}\n%%EOF\n`, "latin1"));
}

describe("PDF/UA figure evidence in structure elements (#1442)", () => {
  it.each([
    ["classic", "a marked-content reference"],
    ["attribute", "an attribute dictionary"],
    ["compressed", "both nested dictionaries in a Flate object stream"],
  ])("finds the figure's own /Alt in %s after %s", (name) => {
    const report = validatePdfCompliance(structurePdf(name));
    expect(report.figureCount).toBe(1);
    expect(report.figureMissingAltCount).toBe(0);
    expect(report.isPdfuaCompliant).toBe(true);
    expect(report.issues.map(({ code }) => code)).toEqual([]);
    const summary = summarizePdfCompliance(report);
    expect(summary.checks).toContainEqual({ code: "PDFUA_FIGURE_ALT", status: "pass" });
    expect(summary.counts).toEqual({ pass: 7, fail: 0, "not-applicable": 1, unknown: 0 });
    expect([summary.pdfa, summary.pdfua, summary.overall]).toEqual(["pass", "pass", "pass"]);
  });

  it("reports one missing /Alt for a readable compressed figure", () => {
    const report = validatePdfCompliance(structurePdf("missing"));
    expect(report.figureCount).toBe(1);
    expect(report.figureMissingAltCount).toBe(1);
    expect(report.isPdfuaCompliant).toBe(false);
    expect(report.issues.map(({ code }) => code)).toEqual(["PDFUA_FIGURE_MISSING_ALT"]);
    const summary = summarizePdfCompliance(report);
    expect(summary.checks).toContainEqual({ code: "PDFUA_FIGURE_ALT", status: "fail" });
    expect(summary.counts).toEqual({ pass: 6, fail: 1, "not-applicable": 1, unknown: 0 });
    expect([summary.pdfa, summary.pdfua, summary.overall]).toEqual(["pass", "fail", "fail"]);
  });

  it.each(["unsupported", "incomplete"] as const)(
    "leaves every check unknown for an %s object stream",
    (mode) => {
      const report = validatePdfCompliance(unavailableFigure(mode));
      expect(report.figureCount).toBe(0);
      expect(report.figureMissingAltCount).toBe(0);
      expect(report.isPdfuaCompliant).toBe(false);
      expect(report.issues.map(({ code }) => code)).toEqual([]);
      const summary = summarizePdfCompliance(report);
      expect(summary.checks).toContainEqual({ code: "PDFUA_FIGURE_ALT", status: "unknown" });
      expect(summary.counts).toEqual({ pass: 0, fail: 0, "not-applicable": 0, unknown: 8 });
      expect([summary.pdfa, summary.pdfua, summary.overall]).toEqual([
        "unknown",
        "unknown",
        "unknown",
      ]);
    },
  );
});
