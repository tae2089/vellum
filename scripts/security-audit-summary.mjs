import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isValidIsoDate } from "./check-audit-exceptions.mjs";

export const AUDIT_STATUS = Object.freeze({
  passed: "passed",
  policyFailed: "policy_failed",
  error: "error",
  notRun: "not_run",
});

export const REQUIRED_AUDIT_CHECKS = Object.freeze(["js-audit", "rust-audit"]);

const SEVERITY_ORDER = Object.freeze(["info", "low", "moderate", "high", "critical"]);
const SEVERITY_RANK = Object.freeze(
  Object.fromEntries(SEVERITY_ORDER.map((level, index) => [level, index])),
);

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

function getSeverityRank(level) {
  if (typeof level !== "string") return -1;
  const normalized = level.trim().toLowerCase();
  return Object.hasOwn(SEVERITY_RANK, normalized) ? SEVERITY_RANK[normalized] : -1;
}

function readNonEmptyString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getValidNpmExceptionId(entry, refDate) {
  if (!entry || typeof entry !== "object") return "";
  if (
    String(entry.ecosystem ?? "")
      .trim()
      .toLowerCase() !== "npm"
  ) {
    return "";
  }
  const id = readNonEmptyString(entry.id);
  const ownerRole = readNonEmptyString(entry.ownerRole);
  const approvalRef = readNonEmptyString(entry.approvalRef);
  const expiry = readNonEmptyString(entry.reviewExpiresAt);
  if (!id || !ownerRole || !approvalRef || !isValidIsoDate(expiry)) return "";
  return expiry > refDate ? id : "";
}

/**
 * Returns npm exception IDs from `scripts/audit-exceptions.json` that have complete
 * metadata and an unexpired review date strictly after `referenceDate` (#1105, #1407).
 */
export function getValidNpmExceptionIds(registryExceptions = [], referenceDate) {
  const valid = new Set();
  const refDate =
    typeof referenceDate === "string" && isValidIsoDate(referenceDate)
      ? referenceDate
      : new Date().toISOString().slice(0, 10);

  for (const entry of registryExceptions) {
    const id = getValidNpmExceptionId(entry, refDate);
    if (id) valid.add(id);
  }
  return valid;
}

function isAdvisoryExcepted(advisory, validIds) {
  if (!advisory || typeof advisory !== "object" || validIds.size === 0) return false;
  const candidates = [];
  if (typeof advisory.github_advisory_id === "string") {
    candidates.push(advisory.github_advisory_id.trim());
  }
  if (Array.isArray(advisory.cves)) {
    for (const cve of advisory.cves) {
      if (typeof cve === "string") candidates.push(cve.trim());
    }
  }
  if (advisory.id !== undefined && advisory.id !== null) {
    candidates.push(String(advisory.id).trim());
  }
  return candidates.some((id) => id.length > 0 && validIds.has(id));
}

function hasCountAtOrAbove(vulns, minRank) {
  if (!vulns || typeof vulns !== "object") return false;
  for (const level of SEVERITY_ORDER) {
    if (SEVERITY_RANK[level] < minRank) continue;
    if (Number(vulns[level]) > 0) return true;
  }
  return false;
}

function evaluatePnpmPayload(data, exitCode, minSeverity, registryExceptions, referenceDate) {
  if (data?.error) return AUDIT_STATUS.error;

  const minRank = getSeverityRank(minSeverity) >= 0 ? getSeverityRank(minSeverity) : 3;
  const advisories = data?.advisories;
  if (advisories && typeof advisories === "object" && !Array.isArray(advisories)) {
    const entries = Object.values(advisories);
    const aboveThreshold = entries.filter((adv) => getSeverityRank(adv?.severity) >= minRank);
    if (aboveThreshold.length > 0) {
      const validIds = getValidNpmExceptionIds(registryExceptions, referenceDate);
      const hasUnexcepted = aboveThreshold.some((adv) => !isAdvisoryExcepted(adv, validIds));
      return hasUnexcepted ? AUDIT_STATUS.policyFailed : AUDIT_STATUS.passed;
    }
  }

  if (hasCountAtOrAbove(data?.metadata?.vulnerabilities, minRank)) {
    return AUDIT_STATUS.policyFailed;
  }
  return exitCode === 0 ? AUDIT_STATUS.passed : AUDIT_STATUS.error;
}

/**
 * Classifies a pnpm audit (`--audit-level=<level> --json`) run outcome into a canonical status.
 * Exceptions are allowed strictly via unexpired npm entries from `scripts/audit-exceptions.json`.
 */
export function classifyPnpmAuditResult({
  executed,
  exitCode,
  stdout = "",
  parseError = false,
  minSeverity = "high",
  registryExceptions = [],
  referenceDate,
}) {
  if (!executed) return AUDIT_STATUS.notRun;
  if (parseError) return AUDIT_STATUS.error;

  const hasStdout = typeof stdout === "string" && stdout.trim().length > 0;
  if (!hasStdout) {
    return exitCode === 0 ? AUDIT_STATUS.passed : AUDIT_STATUS.error;
  }
  const parsed = parseJsonSafe(stdout);
  if (!parsed.ok) return AUDIT_STATUS.error;

  return evaluatePnpmPayload(parsed.data, exitCode, minSeverity, registryExceptions, referenceDate);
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
    provided.set(entry.name.trim(), normalizeStatus(entry.status));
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
  return {
    schemaVersion: 1,
    overall: requiredPassed && allChecksPassed ? "passed" : "failed",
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

function loadRegistryExceptions(registryPath) {
  if (!registryPath || !existsSync(registryPath)) return [];
  const parsed = parseJsonSafe(readFileSafe(registryPath));
  return parsed.ok && Array.isArray(parsed.data?.exceptions) ? parsed.data.exceptions : [];
}

function resolveCheckFromArgs(argv, prefix, classifier, extraOptions = {}) {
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
  const stdout = readFileSafe(readArgValue(argv, `--${prefix}-file`));
  return classifier({ executed, exitCode, stdout, ...extraOptions });
}

function runCli(argv) {
  const minSeverity = readArgValue(argv, "--min-severity") ?? "high";
  const registryPath =
    readArgValue(argv, "--registry") ?? join(process.cwd(), "scripts/audit-exceptions.json");
  const referenceDate = readArgValue(argv, "--date") ?? new Date().toISOString().slice(0, 10);
  const registryExceptions = loadRegistryExceptions(registryPath);

  const results = [
    {
      name: "js-audit",
      status: resolveCheckFromArgs(argv, "js", classifyPnpmAuditResult, {
        minSeverity,
        registryExceptions,
        referenceDate,
      }),
    },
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
  if (outPath) writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  if (argv.includes("--step-summary") && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, "utf8");
  }
  process.stdout.write(
    argv.includes("--json") ? `${JSON.stringify(summary, null, 2)}\n` : markdown,
  );
  process.exit(summary.overall === "passed" ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}
