import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const AUDIT_STATUS = Object.freeze({
  passed: "passed",
  policyFailed: "policy_failed",
  error: "error",
  notRun: "not_run",
});

export const REQUIRED_AUDIT_CHECKS = Object.freeze(["js-audit", "rust-audit"]);

const VALID_STATUSES = new Set(Object.values(AUDIT_STATUS));

const NEXT_ACTIONS = Object.freeze({
  [AUDIT_STATUS.passed]: "No action required.",
  [AUDIT_STATUS.policyFailed]:
    "Review policy findings privately and update dependency or submit approved exception review.",
  [AUDIT_STATUS.error]:
    "Check runner diagnostics and registry/tool availability, then rerun the audit.",
  [AUDIT_STATUS.notRun]: "Ensure the required audit step executes before marking overall pass.",
});

const STATUS_LABELS = Object.freeze({
  [AUDIT_STATUS.passed]: "passed (완료)",
  [AUDIT_STATUS.policyFailed]: "policy_failed (정책 기준 미충족)",
  [AUDIT_STATUS.error]: "error (실행 오류)",
  [AUDIT_STATUS.notRun]: "not_run (미실행)",
});

function parseJsonSafe(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, data: null };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, data: null };
  }
}

/**
 * Classifies a pnpm audit (`--audit-level=high --json`) run outcome into a canonical status.
 */
export function classifyPnpmAuditResult({ executed, exitCode, stdout = "", parseError = false }) {
  if (!executed) return AUDIT_STATUS.notRun;
  if (parseError) return AUDIT_STATUS.error;
  if (exitCode === 0) return AUDIT_STATUS.passed;

  const parsed = parseJsonSafe(stdout);
  if (!parsed.ok || parsed.data?.error) {
    return AUDIT_STATUS.error;
  }
  const vulns = parsed.data?.metadata?.vulnerabilities;
  if (vulns && (Number(vulns.high) > 0 || Number(vulns.critical) > 0)) {
    return AUDIT_STATUS.policyFailed;
  }
  return AUDIT_STATUS.error;
}

/**
 * Classifies a cargo audit (`--json`) run outcome into a canonical status.
 */
export function classifyCargoAuditResult({ executed, exitCode, stdout = "", parseError = false }) {
  if (!executed) return AUDIT_STATUS.notRun;
  if (parseError) return AUDIT_STATUS.error;
  if (exitCode === 0) return AUDIT_STATUS.passed;

  const parsed = parseJsonSafe(stdout);
  if (!parsed.ok) return AUDIT_STATUS.error;
  const vulns = parsed.data?.vulnerabilities;
  if (vulns?.found === true || Number(vulns?.count) > 0) {
    return AUDIT_STATUS.policyFailed;
  }
  return AUDIT_STATUS.error;
}

/**
 * Classifies the audit exceptions expiry check exit code into a canonical status.
 */
export function classifyExceptionsCheckResult({ executed, exitCode }) {
  if (!executed) return AUDIT_STATUS.notRun;
  if (exitCode === 0) return AUDIT_STATUS.passed;
  if (exitCode === 1) return AUDIT_STATUS.policyFailed;
  return AUDIT_STATUS.error;
}

function normalizeStatus(rawStatus) {
  if (typeof rawStatus === "string" && VALID_STATUSES.has(rawStatus)) {
    return rawStatus;
  }
  return AUDIT_STATUS.notRun;
}

/**
 * Builds a privacy-safe audit summary containing only check name, status, and next action (#1106).
 * Missing required checks are recorded as `not_run` and prevent overall pass.
 */
export function buildAuditSummary(results = [], options = {}) {
  const requiredChecks = options.requiredChecks ?? REQUIRED_AUDIT_CHECKS;
  const provided = new Map();
  for (const entry of results) {
    if (!entry || typeof entry.name !== "string" || !entry.name.trim()) continue;
    const name = entry.name.trim();
    const status = normalizeStatus(entry.status);
    provided.set(name, status);
  }

  const orderedNames = [...new Set([...requiredChecks, ...provided.keys()])];
  const checks = orderedNames.map((name) => {
    const status = provided.get(name) ?? AUDIT_STATUS.notRun;
    return {
      name,
      status,
      required: requiredChecks.includes(name),
      nextAction: NEXT_ACTIONS[status],
    };
  });

  const requiredPassed = requiredChecks.every((name) => provided.get(name) === AUDIT_STATUS.passed);
  const allChecksPassed = checks.every((check) => check.status === AUDIT_STATUS.passed);
  const overall = requiredPassed && allChecksPassed ? "passed" : "failed";

  return {
    schemaVersion: 1,
    overall,
    checks,
  };
}

/**
 * Renders the summary as a Markdown table with strictly check name, status, and next action.
 */
export function formatAuditSummaryMarkdown(summary) {
  const lines = [
    "## Security Audit Summary",
    "",
    "| Check | Status | Next action |",
    "| --- | --- | --- |",
  ];
  for (const check of summary.checks) {
    const label = STATUS_LABELS[check.status] ?? check.status;
    lines.push(`| ${check.name} | ${label} | ${check.nextAction} |`);
  }
  lines.push("", `**Overall**: ${summary.overall === "passed" ? "PASSED" : "FAILED"}`);
  return `${lines.join("\n")}\n`;
}

function readArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1] !== undefined) return argv[idx + 1];
  return undefined;
}

function parseExitCode(raw) {
  if (raw === undefined || raw === "") return null;
  const num = Number(raw);
  return Number.isInteger(num) ? num : null;
}

function readFileSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return "";
  return readFileSync(filePath, "utf8");
}

function resolveCheckFromArgs(argv, prefix, classifier) {
  const explicitStatus = readArgValue(argv, `--${prefix}-status`);
  if (explicitStatus !== undefined) {
    return normalizeStatus(explicitStatus);
  }
  const executedRaw = readArgValue(argv, `--${prefix}-executed`);
  const executed = executedRaw === "true" || executedRaw === "1";
  const exitCode = parseExitCode(readArgValue(argv, `--${prefix}-exit`));
  if (!executed || exitCode === null) {
    return AUDIT_STATUS.notRun;
  }
  const filePath = readArgValue(argv, `--${prefix}-file`);
  const stdout = readFileSafe(filePath);
  return classifier({ executed, exitCode, stdout });
}

function runCli(argv) {
  const results = [
    { name: "js-audit", status: resolveCheckFromArgs(argv, "js", classifyPnpmAuditResult) },
    { name: "rust-audit", status: resolveCheckFromArgs(argv, "rust", classifyCargoAuditResult) },
  ];

  const hasExceptionsArgs =
    readArgValue(argv, "--exceptions-status") !== undefined ||
    readArgValue(argv, "--exceptions-executed") !== undefined;
  if (hasExceptionsArgs) {
    results.push({
      name: "audit-exceptions",
      status: resolveCheckFromArgs(argv, "exceptions", classifyExceptionsCheckResult),
    });
  }

  const summary = buildAuditSummary(results);
  const markdown = formatAuditSummaryMarkdown(summary);
  const outPath = readArgValue(argv, "--out");
  if (outPath) {
    writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  }
  if (argv.includes("--step-summary") && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, "utf8");
  }
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(markdown);
  }
  process.exit(summary.overall === "passed" ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}
