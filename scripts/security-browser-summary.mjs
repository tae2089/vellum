import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ALL_REQUIRED_BROWSERS = Object.freeze(["chromium", "webkit", "firefox"]);

export const BROWSER_STATUS = Object.freeze({
  passed: "passed",
  failed: "failed",
  zeroTests: "zero_tests",
  missing: "missing",
  error: "error",
});

const STATUS_LABELS = Object.freeze({
  [BROWSER_STATUS.passed]: "passed",
  [BROWSER_STATUS.failed]: "failed",
  [BROWSER_STATUS.zeroTests]: "zero_tests",
  [BROWSER_STATUS.missing]: "missing",
  [BROWSER_STATUS.error]: "error",
});

function toNonNegativeInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
}

/**
 * Extracts strictly numeric summary counts from a Playwright JSON report (#1209, #819).
 * Never retains test titles, error messages, traces, stdout, stderr, or file paths.
 */
export function parsePlaywrightReport(rawJsonText) {
  if (typeof rawJsonText !== "string" || !rawJsonText.trim()) {
    return { ok: false, counts: null, topLevelErrors: 0 };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return { ok: false, counts: null, topLevelErrors: 0 };
  }
  if (!parsed || typeof parsed !== "object" || !parsed.stats || typeof parsed.stats !== "object") {
    return { ok: false, counts: null, topLevelErrors: 0 };
  }
  const expected = toNonNegativeInt(parsed.stats.expected);
  const unexpected = toNonNegativeInt(parsed.stats.unexpected);
  const skipped = toNonNegativeInt(parsed.stats.skipped);
  const flaky = parsed.stats.flaky === undefined ? 0 : toNonNegativeInt(parsed.stats.flaky);
  if (expected === null || unexpected === null || skipped === null || flaky === null) {
    return { ok: false, counts: null, topLevelErrors: 0 };
  }
  const topLevelErrors = Array.isArray(parsed.errors) ? parsed.errors.length : 0;
  return {
    ok: true,
    counts: { passed: expected, flaky, failed: unexpected, skipped },
    topLevelErrors,
  };
}

/**
 * Evaluates a single browser's security regression run outcome without exposing raw output.
 */
export function evaluateBrowserEntry({ browser, exists, rawJson, exitCode = null }) {
  const name = String(browser).trim().toLowerCase();
  const emptyCounts = { passed: 0, flaky: 0, failed: 0, skipped: 0 };
  if (!exists) {
    return { browser: name, status: BROWSER_STATUS.missing, ...emptyCounts };
  }
  const report = parsePlaywrightReport(rawJson);
  if (!report.ok || report.topLevelErrors > 0) {
    return {
      browser: name,
      status: BROWSER_STATUS.error,
      ...(report.counts ?? emptyCounts),
    };
  }
  const { passed, flaky, failed, skipped } = report.counts;
  if (failed > 0) {
    return { browser: name, status: BROWSER_STATUS.failed, passed, flaky, failed, skipped };
  }
  if (exitCode !== null && exitCode !== undefined && exitCode !== 0) {
    return { browser: name, status: BROWSER_STATUS.error, passed, flaky, failed, skipped };
  }
  if (passed + flaky === 0) {
    return { browser: name, status: BROWSER_STATUS.zeroTests, passed, flaky, failed, skipped };
  }
  return { browser: name, status: BROWSER_STATUS.passed, passed, flaky, failed, skipped };
}

/**
 * Builds the aggregated multi-browser summary (#1209).
 * Missing required browser, zero executed tests, failures, or errors all fail overall status.
 */
export function buildBrowserMatrixSummary(entries, requiredBrowsers = ALL_REQUIRED_BROWSERS) {
  const required = requiredBrowsers.map((b) => String(b).trim().toLowerCase()).filter(Boolean);
  const byBrowser = new Map();
  for (const entry of entries) {
    byBrowser.set(entry.browser, entry);
  }
  const browsers = [];
  for (const req of required) {
    if (byBrowser.has(req)) {
      browsers.push(byBrowser.get(req));
      byBrowser.delete(req);
    } else {
      browsers.push(evaluateBrowserEntry({ browser: req, exists: false, rawJson: "" }));
    }
  }
  for (const extra of byBrowser.values()) {
    browsers.push(extra);
  }
  const totals = browsers.reduce(
    (acc, row) => ({
      passed: acc.passed + row.passed + row.flaky,
      failed: acc.failed + row.failed,
      skipped: acc.skipped + row.skipped,
    }),
    { passed: 0, failed: 0, skipped: 0 },
  );
  const overall =
    required.length > 0 && browsers.every((row) => row.status === BROWSER_STATUS.passed)
      ? "passed"
      : "failed";
  return { overall, requiredBrowsers: required, browsers, totals };
}

/**
 * Formats a privacy-safe Markdown summary containing strictly browser names, status, and counts.
 */
export function formatBrowserSummaryMarkdown(
  summary,
  heading = "Security Regression Browser Matrix",
) {
  const lines = [
    `### ${heading}`,
    "",
    "| Browser | Status | Passed | Failed | Skipped |",
    "| --- | --- | ---: | ---: | ---: |",
  ];
  for (const row of summary.browsers) {
    const label = STATUS_LABELS[row.status] ?? BROWSER_STATUS.error;
    const passedTotal = row.passed + row.flaky;
    lines.push(`| ${row.browser} | ${label} | ${passedTotal} | ${row.failed} | ${row.skipped} |`);
  }
  lines.push("");
  lines.push(
    `Totals: passed=${summary.totals.passed}, failed=${summary.totals.failed}, skipped=${summary.totals.skipped}`,
  );
  lines.push(`Overall: **${summary.overall.toUpperCase()}**`);
  return `${lines.join("\n")}\n`;
}

function parseKeyValueArg(raw) {
  const idx = raw.indexOf("=");
  if (idx <= 0) return null;
  return { key: raw.slice(0, idx).trim().toLowerCase(), value: raw.slice(idx + 1).trim() };
}

function applyBrowserFlag(state, flag, value) {
  if (flag === "--required") {
    state.requiredBrowsers = value
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return;
  }
  if (flag === "--heading") {
    state.heading = value;
    return;
  }
  const kv = parseKeyValueArg(value);
  if (!kv) return;
  if (flag === "--result") {
    state.resultPaths.set(kv.key, kv.value);
  } else if (flag === "--exit") {
    const parsed = Number.parseInt(kv.value, 10);
    state.exitCodes.set(kv.key, Number.isFinite(parsed) ? parsed : 1);
  }
}

function parseCliArgs(argv) {
  const state = {
    requiredBrowsers: [...ALL_REQUIRED_BROWSERS],
    heading: "Security Regression Browser Matrix",
    stepSummary: false,
    resultPaths: new Map(),
    exitCodes: new Map(),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--step-summary") state.stepSummary = true;
    else if (argv[i + 1] !== undefined) applyBrowserFlag(state, arg, argv[++i]);
  }
  return state;
}

function runCli(argv) {
  const args = parseCliArgs(argv);
  const allBrowsers = [...new Set([...args.requiredBrowsers, ...args.resultPaths.keys()])];
  const entries = allBrowsers.map((browser) => {
    const filePath = args.resultPaths.get(browser);
    const exists = Boolean(filePath && existsSync(filePath));
    const rawJson = exists ? readFileSync(filePath, "utf8") : "";
    const exitCode = args.exitCodes.has(browser) ? args.exitCodes.get(browser) : null;
    return evaluateBrowserEntry({ browser, exists, rawJson, exitCode });
  });
  const summary = buildBrowserMatrixSummary(entries, args.requiredBrowsers);
  const markdown = formatBrowserSummaryMarkdown(summary, args.heading);
  process.stdout.write(markdown);
  if (args.stepSummary && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  }
  process.exit(summary.overall === "passed" ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}
