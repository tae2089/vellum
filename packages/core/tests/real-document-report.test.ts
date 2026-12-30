import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateRealDocumentReport } from "../../../scripts/check-real-document-report.mjs";

const ids = ["synthetic-pdf", "synthetic-sheet"];
const browsers = ["chromium", "firefox", "webkit"];

function testResult(projectName: string, description: string, type = "real-document") {
  return {
    projectName,
    annotations: [{ type, description }],
    expectedStatus: "passed",
    status: "expected",
    results: [{ status: "passed", retry: 0 }],
  };
}

function makeReport() {
  return {
    errors: [] as { message: string }[],
    suites: [
      {
        suites: [
          {
            specs: ids.map((id) => ({
              tests: browsers.map((browser) => testResult(`wc-${browser}`, id)),
            })),
          },
          { specs: [{ tests: [testResult("wc-chromium", "checksum control", "helper")] }] },
        ],
      },
    ],
  };
}

function firstCase(report: ReturnType<typeof makeReport>) {
  return report.suites[0].suites[0].specs[0].tests;
}

function webkitFailure(reason: string) {
  return { documentId: ids[0], browser: "webkit", reason };
}

describe("real-document report coverage", () => {
  it("reads nested suites and ignores tests without a real-document annotation", () => {
    expect(validateRealDocumentReport(makeReport(), ids)).toEqual([]);
  });

  it("accepts dedicated browser project names and treats the WC form as the same browser", () => {
    const report = makeReport();
    for (const spec of report.suites[0].suites[0].specs) {
      for (const row of spec.tests) row.projectName = row.projectName.slice(3);
    }
    expect(validateRealDocumentReport(report, ids)).toEqual([]);
    firstCase(report).push(testResult("wc-webkit", ids[0]));
    expect(validateRealDocumentReport(report, ids)).toEqual([webkitFailure("duplicate")]);
  });

  it("distinguishes a missing result, a skip, and a duplicate in separate suites", () => {
    const missing = makeReport();
    firstCase(missing).pop();
    expect(validateRealDocumentReport(missing, ids)).toEqual([webkitFailure("missing")]);

    const skipped = makeReport();
    firstCase(skipped)[2].expectedStatus = "skipped";
    firstCase(skipped)[2].results[0].status = "skipped";
    expect(validateRealDocumentReport(skipped, ids)).toEqual([webkitFailure("skipped")]);

    const duplicate = makeReport();
    duplicate.suites[0].suites.push({ specs: [{ tests: [firstCase(duplicate)[2]] }] });
    expect(validateRealDocumentReport(duplicate, ids)).toEqual([webkitFailure("duplicate")]);
  });

  it("requires every requested browser regardless of which projects appear in the report", () => {
    const report = makeReport();
    const specs = report.suites[0].suites[0].specs;
    for (const spec of specs)
      spec.tests = spec.tests.filter(({ projectName }) => projectName !== "wc-webkit");
    expect(validateRealDocumentReport(report, ids)).toEqual([
      webkitFailure("missing"),
      { ...webkitFailure("missing"), documentId: ids[1] },
    ]);
    expect(validateRealDocumentReport(report, ids, ["chromium", "firefox"])).toEqual([]);
    expect(validateRealDocumentReport(report, ids, ["webkit", "webkit"])).toEqual([
      { documentId: null, browser: null, reason: "invalid-browser-scope" },
    ]);
  });

  it("rejects no attempts, failed assertions, and retried passes", () => {
    const report = makeReport();
    const row = firstCase(report)[2];
    row.results = [];
    expect(validateRealDocumentReport(report, ids)).toEqual([webkitFailure("not-run")]);
    row.results = [{ status: "failed", retry: 0 }];
    expect(validateRealDocumentReport(report, ids)).toEqual([webkitFailure("failed")]);
    row.results.push({ status: "passed", retry: 1 });
    expect(validateRealDocumentReport(report, ids)).toEqual([webkitFailure("multiple-attempts")]);
  });

  it("rejects unknown input without exposing raw errors, document names, or project names", () => {
    const report = makeReport();
    report.errors.push({ message: "reporter diagnostic with confidential content" });
    firstCase(report)[2].annotations[0].description = "unregistered private title";
    firstCase(report).push(testResult("private project name", ids[0]));
    expect(validateRealDocumentReport(report, ids)).toEqual([
      { documentId: null, browser: null, reason: "global-error" },
      { documentId: null, browser: "webkit", reason: "invalid-document-id" },
      { documentId: ids[0], browser: null, reason: "unexpected-project" },
      webkitFailure("missing"),
    ]);
  });

  it("rejects an empty or duplicate inventory and malformed reports", () => {
    const invalidInventory = [{ documentId: null, browser: null, reason: "invalid-inventory" }];
    expect(validateRealDocumentReport(makeReport(), [])).toEqual(invalidInventory);
    expect(validateRealDocumentReport(makeReport(), [ids[0], ids[0]])).toEqual(invalidInventory);
    expect(validateRealDocumentReport({ suites: [{ specs: false }], errors: [] }, ids)).toEqual([
      { documentId: null, browser: null, reason: "malformed-report" },
    ]);
  });

  it("exits nonzero with only a scoped JSON diagnostic for a skipped browser case", () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-real-document-report-"));
    try {
      const file = join(dir, "report.json");
      const report = makeReport();
      firstCase(report)[2].results[0].status = "skipped";
      writeFileSync(file, JSON.stringify(report));
      const script = fileURLToPath(
        new URL("../../../scripts/check-real-document-report.mjs", import.meta.url),
      );
      const outcome = spawnSync(
        process.execPath,
        [script, file, ...ids.map((id) => `--document=${id}`)],
        { encoding: "utf8" },
      );
      expect(outcome.status).toBe(1);
      expect(outcome.stderr).toBe("");
      expect(JSON.parse(outcome.stdout)).toEqual([webkitFailure("skipped")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
