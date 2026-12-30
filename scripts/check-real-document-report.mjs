import { existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const REAL_DOCUMENT_BROWSERS = ["chromium", "firefox", "webkit"];
const ANNOTATION = "real-document";

function finding(reason, documentId = null, browser = null) {
  return { documentId, browser, reason };
}

function list(value = []) {
  if (!Array.isArray(value)) throw new TypeError("Expected a list in the Playwright report");
  return value;
}

function* cases(suites) {
  for (const suite of suites) {
    for (const spec of list(suite.specs)) yield* list(spec.tests);
    yield* cases(list(suite.suites));
  }
}

function resultReason(test) {
  const attempts = list(test.results);
  if (test.expectedStatus === "skipped" || attempts.some(({ status }) => status === "skipped")) {
    return "skipped";
  }
  if (attempts.length === 0) return "not-run";
  if (attempts.length > 1 || attempts[0].retry !== 0) return "multiple-attempts";
  if (
    test.expectedStatus !== "passed" ||
    test.status !== "expected" ||
    attempts[0].status !== "passed"
  ) {
    return "failed";
  }
  return undefined;
}

function collectResults(report, expected, documentIds) {
  const findings = [];
  if (report.errors.length > 0) findings.push(finding("global-error"));
  for (const test of cases(report.suites)) {
    const annotations = list(test.annotations).filter(({ type }) => type === ANNOTATION);
    // Supporting tests (e.g. the checksum negative control) are checked by the Playwright exit code.
    if (annotations.length === 0) continue;
    const browser = REAL_DOCUMENT_BROWSERS.find(
      (name) => test.projectName === name || test.projectName === `wc-${name}`,
    );
    const documents = expected.get(browser);
    const id = annotations.length === 1 ? annotations[0].description : undefined;
    if (!documents) {
      findings.push(finding("unexpected-project", documentIds.includes(id) ? id : null, browser));
      continue;
    }
    const coverage = documents.get(id);
    if (!coverage) {
      findings.push(finding("invalid-document-id", null, browser));
      continue;
    }
    coverage.count += 1;
    const reason = resultReason(test);
    if (reason) coverage.reasons.add(reason);
  }
  return [...findings, ...summarizeCoverage(expected)];
}

function summarizeCoverage(expected) {
  const findings = [];
  for (const [browser, documents] of expected) {
    for (const [id, { count, reasons }] of documents) {
      if (count === 0) findings.push(finding("missing", id, browser));
      if (count > 1) findings.push(finding("duplicate", id, browser));
      for (const reason of reasons) findings.push(finding(reason, id, browser));
    }
  }
  return findings;
}

export function isRealDocumentInventory(documentIds) {
  return (
    Array.isArray(documentIds) &&
    documentIds.length > 0 &&
    new Set(documentIds).size === documentIds.length &&
    documentIds.every((id) => typeof id === "string" && id.length > 0 && id.trim() === id)
  );
}

/** Checks coverage against an independent document inventory and browser scope. */
export function validateRealDocumentReport(report, documentIds, browsers = REAL_DOCUMENT_BROWSERS) {
  if (!isRealDocumentInventory(documentIds)) {
    return [finding("invalid-inventory")];
  }
  if (
    !Array.isArray(browsers) ||
    browsers.length === 0 ||
    new Set(browsers).size !== browsers.length ||
    browsers.some((browser) => !REAL_DOCUMENT_BROWSERS.includes(browser))
  ) {
    return [finding("invalid-browser-scope")];
  }
  if (!Array.isArray(report?.suites) || !Array.isArray(report.errors)) {
    return [finding("malformed-report")];
  }

  const expected = new Map(
    browsers.map((browser) => [
      browser,
      new Map(documentIds.map((id) => [id, { count: 0, reasons: new Set() }])),
    ]),
  );
  try {
    return collectResults(report, expected, documentIds);
  } catch {
    return [finding("malformed-report")];
  }
}

function runCli([file, ...options]) {
  const documents = [];
  const browsers = [];
  if (!file || file.startsWith("--")) return [finding("invalid-arguments")];
  for (const option of options) {
    if (option.startsWith("--document=")) documents.push(option.slice("--document=".length));
    else if (option.startsWith("--browser=")) browsers.push(option.slice("--browser=".length));
    else return [finding("invalid-arguments")];
  }
  try {
    const report = JSON.parse(readFileSync(file, "utf8"));
    return validateRealDocumentReport(
      report,
      documents,
      browsers.length ? browsers : REAL_DOCUMENT_BROWSERS,
    );
  } catch {
    return [finding("malformed-report")];
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const findings = runCli(process.argv.slice(2));
  console.log(JSON.stringify(findings));
  process.exitCode = findings.length === 0 ? 0 : 1;
}
