import path from "node:path";
import { expect, test } from "@playwright/test";
import type {
  PdfComplianceCheckCode,
  PdfComplianceReport,
  PdfComplianceStatus,
} from "../../packages/core/src/index.js";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const fixtureUrl = `/@fs/${path.resolve("tests/e2e/compliance-fixture.ts").replaceAll(path.sep, "/")}`;

function checks(...changes: [PdfComplianceCheckCode, PdfComplianceStatus][]) {
  const entries = new Map<PdfComplianceCheckCode, PdfComplianceStatus>([
    ["PDFA_XMP", "pass"],
    ["PDFA_ID", "pass"],
    ["PDFA_OUTPUT_INTENTS", "pass"],
    ["PDFA_FONT_EMBEDDING", "not-applicable"],
    ["PDFUA_STRUCTURE", "pass"],
    ["PDFUA_MARKED", "pass"],
    ["PDFUA_LANGUAGE", "pass"],
    ["PDFUA_FIGURE_ALT", "pass"],
    ...changes,
  ]);
  return Object.fromEntries(entries);
}

const passing = {
  checks: checks(),
  counts: { pass: 7, fail: 0, "not-applicable": 1, unknown: 0 },
  pdfa: "pass",
  pdfua: "pass",
  overall: "pass",
};

const expected = {
  pass: passing,
  "no-figures": {
    ...passing,
    checks: checks(["PDFUA_FIGURE_ALT", "not-applicable"]),
    counts: { pass: 6, fail: 0, "not-applicable": 2, unknown: 0 },
  },
  fail: {
    checks: checks(
      ["PDFA_XMP", "fail"],
      ["PDFA_ID", "fail"],
      ["PDFA_OUTPUT_INTENTS", "fail"],
      ["PDFUA_LANGUAGE", "fail"],
      ["PDFUA_FIGURE_ALT", "fail"],
    ),
    counts: { pass: 2, fail: 5, "not-applicable": 1, unknown: 0 },
    pdfa: "fail",
    pdfua: "fail",
    overall: "fail",
  },
};

for (const mode of ["pass", "no-figures", "fail"] as const) {
  test(`PDF compliance summary agrees for TypeScript and Worker: ${mode} (#1148)`, async ({
    page,
  }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, fixtureUrl, mode }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const fixture: typeof import("./compliance-fixture.js") = await import(fixtureUrl);
        const input = fixture.complianceFixture(mode);

        // Keep the document, metadata, issue messages and raw reports inside the browser.
        function project(report: Partial<PdfComplianceReport>) {
          const { checks, counts, pdfa, pdfua, overall } = api.summarizePdfCompliance(report);
          return {
            checks: Object.fromEntries(checks.map(({ code, status }) => [code, status])),
            counts: {
              pass: counts.pass,
              fail: counts.fail,
              "not-applicable": counts["not-applicable"],
              unknown: counts.unknown,
            },
            pdfa,
            pdfua,
            overall,
          };
        }

        function inspect(report: PdfComplianceReport) {
          const complete = project(report);
          if (mode !== "pass") return { complete };
          // Both legacy booleans remain true while evidence becomes incomplete.
          const partial: Partial<PdfComplianceReport> = { ...report };
          delete partial.hasDocumentLang;
          return {
            complete,
            missingLanguage: project(partial),
            unavailable: project({
              ...report,
              unavailableChecks: ["PDFA_OUTPUT_INTENTS", "PDFA_FONT_EMBEDDING", "PDFUA_FIGURE_ALT"],
            }),
          };
        }

        const ts = inspect(api.validatePdfCompliance(input));
        const worker = new api.PdfWorkerClient();
        try {
          await worker.init(new URL("/vellum-assets/wasm", location.href).href);
          await worker.open(input, "sample.pdf");
          return { ts, worker: inspect(await worker.validateCompliance()) };
        } finally {
          worker.dispose();
        }
      },
      { apiUrl, fixtureUrl, mode },
    );

    expect(result.ts.complete).toEqual(expected[mode]);
    expect(result.worker).toEqual(result.ts);
    if (mode === "pass") {
      expect(result.ts.missingLanguage).toEqual({
        checks: checks(["PDFUA_LANGUAGE", "unknown"]),
        counts: { pass: 6, fail: 0, "not-applicable": 1, unknown: 1 },
        pdfa: "pass",
        pdfua: "unknown",
        overall: "unknown",
      });
      expect(result.ts.unavailable).toEqual({
        checks: checks(
          ["PDFA_OUTPUT_INTENTS", "unknown"],
          ["PDFA_FONT_EMBEDDING", "unknown"],
          ["PDFUA_FIGURE_ALT", "unknown"],
        ),
        counts: { pass: 5, fail: 0, "not-applicable": 0, unknown: 3 },
        pdfa: "unknown",
        pdfua: "unknown",
        overall: "unknown",
      });
    }
  });
}
