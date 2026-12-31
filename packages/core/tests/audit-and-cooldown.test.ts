import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkAuditExceptions,
  formatAuditExceptionsSummary,
  isValidIsoDate,
  parseCargoAuditIgnoreIds,
  parseNpmAuditIgnoreIds,
} from "../../../scripts/check-audit-exceptions.mjs";
import {
  AUDIT_STATUS,
  buildAuditSummary,
  classifyCargoAuditResult,
  classifyExceptionsCheckResult,
  classifyPnpmAuditResult,
  formatAuditSummaryMarkdown,
} from "../../../scripts/security-audit-summary.mjs";

const REPO_ROOT = join(import.meta.dirname, "../../..");

describe("audit exception expiry lifecycle (#1105)", () => {
  const REF_DATE = "2026-06-15";

  it("validates strict YYYY-MM-DD calendar dates", () => {
    expect(isValidIsoDate("2026-06-15")).toBe(true);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("2026-6-15")).toBe(false);
    expect(isValidIsoDate("")).toBe(false);
  });

  it("parses active ignores from Cargo audit.toml and npm configs", () => {
    const cargoToml = [
      "[advisories]",
      "ignore = [",
      "  # internal rationale MUST NOT leak into summaries",
      '  "RUSTSEC-2026-0001",',
      "  'RUSTSEC-2026-0002', # inline note",
      "]",
    ].join("\n");
    expect(parseCargoAuditIgnoreIds(cargoToml)).toEqual(["RUSTSEC-2026-0001", "RUSTSEC-2026-0002"]);

    const npmIds = parseNpmAuditIgnoreIds(
      { pnpm: { auditConfig: { ignoreGhsas: ["GHSA-aaaa-bbbb-cccc"] } } },
      "auditConfig:\n  ignoreCves:\n    - CVE-2026-1234\n",
    );
    expect(npmIds).toEqual(["GHSA-aaaa-bbbb-cccc", "CVE-2026-1234"]);
  });

  it("handles empty active and registry lists", () => {
    const result = checkAuditExceptions({
      activeExceptions: [],
      registryExceptions: [],
      referenceDate: REF_DATE,
    });
    expect(result.passed).toBe(true);
    expect(result.total).toBe(0);
    expect(result.failureCount).toBe(0);
    expect(formatAuditExceptionsSummary(result)).toContain("PASSED");
  });

  it("distinguishes before-expiry, due-today, and after-expiry without auto-extension", () => {
    const base = { ecosystem: "cargo", ownerRole: "security-maintainer", approvalRef: "PR #1" };
    const result = checkAuditExceptions({
      activeExceptions: [
        { ecosystem: "cargo", id: "RUSTSEC-BEFORE" },
        { ecosystem: "cargo", id: "RUSTSEC-TODAY" },
        { ecosystem: "cargo", id: "RUSTSEC-AFTER" },
        { ecosystem: "cargo", id: "RUSTSEC-MISSING-DATE" },
      ],
      registryExceptions: [
        { ...base, id: "RUSTSEC-BEFORE", reviewExpiresAt: "2026-06-16" },
        { ...base, id: "RUSTSEC-TODAY", reviewExpiresAt: "2026-06-15" },
        { ...base, id: "RUSTSEC-AFTER", reviewExpiresAt: "2026-06-14" },
        { ...base, id: "RUSTSEC-MISSING-DATE", reviewExpiresAt: "" },
      ],
      referenceDate: REF_DATE,
    });

    expect(result.passed).toBe(false);
    expect(result.failureCount).toBe(3);

    const byId = new Map(result.items.map((item) => [item.id, item]));
    expect(byId.get("RUSTSEC-BEFORE")?.status).toBe("valid");
    expect(byId.get("RUSTSEC-BEFORE")?.reviewRequired).toBe(false);
    expect(byId.get("RUSTSEC-TODAY")?.status).toBe("due_today");
    expect(byId.get("RUSTSEC-TODAY")?.reviewRequired).toBe(true);
    expect(byId.get("RUSTSEC-AFTER")?.status).toBe("expired");
    expect(byId.get("RUSTSEC-AFTER")?.reviewRequired).toBe(true);
    expect(byId.get("RUSTSEC-MISSING-DATE")?.status).toBe("missing_expiry");
    expect(byId.get("RUSTSEC-MISSING-DATE")?.reviewRequired).toBe(true);

    const summary = formatAuditExceptionsSummary(result);
    expect(summary).toContain("REVIEW_REQUIRED");
    expect(summary).toContain("status=due_today");
    expect(summary).toContain("status=expired");
    expect(summary).toContain("status=missing_expiry");
  });

  it("flags missing metadata, stale registry entries, and duplicates", () => {
    const result = checkAuditExceptions({
      activeExceptions: [
        { ecosystem: "cargo", id: "RUSTSEC-UNREGISTERED" },
        { ecosystem: "npm", id: "GHSA-NO-OWNER" },
      ],
      registryExceptions: [
        {
          ecosystem: "npm",
          id: "GHSA-NO-OWNER",
          ownerRole: "",
          approvalRef: "PR #2",
          reviewExpiresAt: "2026-12-01",
        },
        {
          ecosystem: "cargo",
          id: "RUSTSEC-STALE",
          ownerRole: "sec",
          approvalRef: "PR #3",
          reviewExpiresAt: "2026-12-01",
        },
        {
          ecosystem: "cargo",
          id: "RUSTSEC-STALE",
          ownerRole: "sec",
          approvalRef: "PR #3",
          reviewExpiresAt: "2026-12-01",
        },
      ],
      referenceDate: REF_DATE,
    });

    expect(result.passed).toBe(false);
    const statuses = result.items.map((i) => `${i.id}:${i.status}`);
    expect(statuses).toContain("RUSTSEC-UNREGISTERED:missing_metadata");
    expect(statuses).toContain("GHSA-NO-OWNER:missing_metadata");
    expect(statuses).toContain("RUSTSEC-STALE:stale_registry");
    expect(statuses).toContain("RUSTSEC-STALE:duplicate_metadata");
  });

  it("rejects invalid reference dates", () => {
    expect(() =>
      checkAuditExceptions({ activeExceptions: [], registryExceptions: [], referenceDate: "bad" }),
    ).toThrow(/Invalid reference date/);
  });

  it("cross-checks real repository audit exceptions without leaking TOML comments", () => {
    const toml = readFileSync(join(REPO_ROOT, ".cargo/audit.toml"), "utf8");
    const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
    const workspaceYaml = readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8");
    const registry = JSON.parse(
      readFileSync(join(REPO_ROOT, "scripts/audit-exceptions.json"), "utf8"),
    );

    const activeExceptions = [
      ...parseCargoAuditIgnoreIds(toml).map((id) => ({ ecosystem: "cargo", id })),
      ...parseNpmAuditIgnoreIds(rootPkg, workspaceYaml).map((id) => ({ ecosystem: "npm", id })),
    ];

    const validNow = checkAuditExceptions({
      activeExceptions,
      registryExceptions: registry.exceptions,
      referenceDate: "2026-12-27",
    });
    expect(validNow.passed).toBe(true);
    expect(validNow.total).toBe(activeExceptions.length);

    const summary = formatAuditExceptionsSummary(validNow);
    expect(summary).not.toContain("Marvin Attack");
    expect(summary).not.toContain("Constant-time");

    const dueOnDeadline = checkAuditExceptions({
      activeExceptions,
      registryExceptions: registry.exceptions,
      referenceDate: "2027-03-25",
    });
    // With no active exceptions there is nothing left to review.
    expect(dueOnDeadline.passed).toBe(activeExceptions.length === 0);
    expect(dueOnDeadline.failureCount).toBe(activeExceptions.length);
  });
});

describe("security audit summary status separation (#1106)", () => {
  it("classifies pnpm audit outcomes accurately", () => {
    expect(classifyPnpmAuditResult({ executed: false, exitCode: 0 })).toBe(AUDIT_STATUS.notRun);
    expect(classifyPnpmAuditResult({ executed: true, exitCode: 0, stdout: "{}" })).toBe(
      AUDIT_STATUS.passed,
    );
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: JSON.stringify({ metadata: { vulnerabilities: { high: 1, critical: 0 } } }),
      }),
    ).toBe(AUDIT_STATUS.policyFailed);
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: JSON.stringify({ error: { code: "ECONNRESET" } }),
      }),
    ).toBe(AUDIT_STATUS.error);
    expect(classifyPnpmAuditResult({ executed: true, exitCode: 2, stdout: "not json" })).toBe(
      AUDIT_STATUS.error,
    );
    expect(classifyPnpmAuditResult({ executed: true, exitCode: 1, parseError: true })).toBe(
      AUDIT_STATUS.error,
    );
  });

  it("classifies cargo audit and exceptions check outcomes accurately", () => {
    expect(classifyCargoAuditResult({ executed: false, exitCode: 0 })).toBe(AUDIT_STATUS.notRun);
    expect(classifyCargoAuditResult({ executed: true, exitCode: 0 })).toBe(AUDIT_STATUS.passed);
    expect(
      classifyCargoAuditResult({
        executed: true,
        exitCode: 1,
        stdout: JSON.stringify({ vulnerabilities: { found: true, count: 2 } }),
      }),
    ).toBe(AUDIT_STATUS.policyFailed);
    expect(
      classifyCargoAuditResult({ executed: true, exitCode: 101, stdout: "network error" }),
    ).toBe(AUDIT_STATUS.error);

    expect(classifyExceptionsCheckResult({ executed: false, exitCode: 0 })).toBe(
      AUDIT_STATUS.notRun,
    );
    expect(classifyExceptionsCheckResult({ executed: true, exitCode: 0 })).toBe(
      AUDIT_STATUS.passed,
    );
    expect(classifyExceptionsCheckResult({ executed: true, exitCode: 1 })).toBe(
      AUDIT_STATUS.policyFailed,
    );
    expect(classifyExceptionsCheckResult({ executed: true, exitCode: 2 })).toBe(AUDIT_STATUS.error);
  });

  it("preserves sibling status when one check errors and fails if any required check is missing", () => {
    const allPassed = buildAuditSummary([
      { name: "js-audit", status: AUDIT_STATUS.passed },
      { name: "rust-audit", status: AUDIT_STATUS.passed },
    ]);
    expect(allPassed.overall).toBe("passed");

    const jsErrored = buildAuditSummary([
      { name: "js-audit", status: AUDIT_STATUS.error, raw: "SECRET_STACK_TRACE" },
      { name: "rust-audit", status: AUDIT_STATUS.passed, raw: "ADVISORY_DETAIL" },
    ]);
    expect(jsErrored.overall).toBe("failed");
    expect(jsErrored.checks.find((c) => c.name === "js-audit")?.status).toBe(AUDIT_STATUS.error);
    expect(jsErrored.checks.find((c) => c.name === "rust-audit")?.status).toBe(AUDIT_STATUS.passed);

    const md = formatAuditSummaryMarkdown(jsErrored);
    expect(md).toContain("| js-audit | error (실행 오류) |");
    expect(md).toContain("| rust-audit | passed (완료) |");
    expect(md).toContain("**Overall**: FAILED");
    expect(md).not.toContain("SECRET_STACK_TRACE");
    expect(md).not.toContain("ADVISORY_DETAIL");

    const missingRust = buildAuditSummary([{ name: "js-audit", status: AUDIT_STATUS.passed }]);
    expect(missingRust.overall).toBe("failed");
    expect(missingRust.checks.find((c) => c.name === "rust-audit")?.status).toBe(
      AUDIT_STATUS.notRun,
    );

    const extraFailed = buildAuditSummary([
      { name: "js-audit", status: AUDIT_STATUS.passed },
      { name: "rust-audit", status: AUDIT_STATUS.passed },
      { name: "audit-exceptions", status: AUDIT_STATUS.policyFailed },
    ]);
    expect(extraFailed.overall).toBe("failed");
  });
});

describe("dependency release cooldown configuration (#1274)", () => {
  it("aligns pnpm minimumReleaseAge with dependabot cooldown across all ecosystems", () => {
    const workspaceYaml = readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8");
    const minAgeMatch = /^minimumReleaseAge:\s*(\d+)\s*$/m.exec(workspaceYaml);
    expect(minAgeMatch).not.toBeNull();
    const minAgeMinutes = Number(minAgeMatch?.[1]);
    expect(minAgeMinutes).toBe(10080);
    expect(workspaceYaml).toMatch(/^minimumReleaseAgeStrict:\s*true\s*$/m);

    const dependabotYaml = readFileSync(join(REPO_ROOT, ".github/dependabot.yml"), "utf8");
    const cooldownMatches = [...dependabotYaml.matchAll(/default-days:\s*(\d+)/g)].map((m) =>
      Number(m[1]),
    );
    expect(cooldownMatches).toEqual([7, 7, 7, 7]);
    expect(minAgeMinutes / 1440).toBe(cooldownMatches[0]);
  });

  it("keeps security-audit workflow actions pinned and wired to summary scripts", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/security-audit.yml"), "utf8");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("node scripts/check-audit-exceptions.mjs");
    expect(workflow).toContain("node scripts/security-audit-summary.mjs");
    expect(workflow).not.toContain("pnpm audit --audit-level=high || true");
    expect(workflow).toMatch(/uses:\s+actions\/checkout@[0-9a-f]{40}/);
    expect(workflow).toMatch(/uses:\s+pnpm\/action-setup@[0-9a-f]{40}/);
    expect(workflow).toMatch(/uses:\s+actions\/setup-node@[0-9a-f]{40}/);
    expect(workflow).toMatch(/uses:\s+dtolnay\/rust-toolchain@[0-9a-f]{40}/);
  });
});
