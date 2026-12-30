import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkWorkflowContent,
  checkWorkflowDirectory,
  formatWorkflowFindings,
} from "../../../scripts/check-workflows.mjs";
import {
  buildAssetManifest,
  REQUIRED_WASM_MANIFEST_PATHS,
  validateAssetManifest,
} from "../../../scripts/generate-asset-manifest.mjs";
import {
  AUDIT_STATUS,
  buildAuditSummary,
  classifyPnpmAuditResult,
  formatAuditSummaryMarkdown,
  getValidNpmExceptionIds,
} from "../../../scripts/security-audit-summary.mjs";
import { validateFixturesManifest } from "../../../scripts/verify-fixtures-manifest.mjs";
import {
  REQUIRED_WASM_ASSETS,
  validatePackedFileList,
  verifyPackagesInDir,
} from "../../../scripts/verify-package-files.mjs";

const REPO_ROOT = join(import.meta.dirname, "../../..");
const SHA_A = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const SHA_B = "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";

describe("Phase 109-1: workflow pinning and checkout checks (#1208)", () => {
  it("passes valid SHA-pinned external actions, local actions, and persist-credentials: false", () => {
    const yaml = [
      "name: Synthetic",
      "on: [push]",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Checkout",
      `        uses: actions/checkout@${SHA_A} # v7`,
      "        with:",
      "          persist-credentials: false",
      "      - name: Local helper",
      "        uses: ./.github/actions/local-helper",
      "      - name: Setup node",
      `        uses: actions/setup-node@${SHA_B}`,
      "      - name: Inline script",
      "        run: |",
      "          node -e '",
      '            console.log("ok");',
      "          '",
    ].join("\n");

    const res = checkWorkflowContent(".github/workflows/synthetic.yml", yaml);
    expect(res.status).toBe("passed");
    expect(res.findings).toEqual([]);
    expect(res.summary.localActions).toBe(1);
    expect(res.summary.externalActions).toBe(2);
    expect(res.summary.checkoutSteps).toBe(1);
    expect(res.summary.unavailableConstructs).toBe(0);
  });

  it("reports rule violations for unpinned actions and missing/true persist-credentials", () => {
    const yaml = [
      "name: Violations",
      "jobs:",
      "  bad:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4 # SECRET_TOKEN_SHOULD_NOT_LEAK",
      `      - uses: actions/checkout@${SHA_A}`,
      "        with:",
      "          persist-credentials: true",
      "      - uses: actions/setup-node@main",
      "      - uses: org/repo",
    ].join("\n");

    const res = checkWorkflowContent(".github/workflows/bad.yml", yaml);
    expect(res.status).toBe("violation");
    expect(res.findings.filter((f) => f.rule === "external-action-sha-pin")).toHaveLength(3);
    expect(res.findings.filter((f) => f.rule === "checkout-persist-credentials")).toHaveLength(2);

    const formatted = formatWorkflowFindings(res.findings);
    expect(formatted).toContain(".github/workflows/bad.yml");
    expect(formatted).toContain("external-action-sha-pin");
    expect(formatted).toContain("checkout-persist-credentials");
    expect(formatted).not.toContain("SECRET_TOKEN_SHOULD_NOT_LEAK");
    expect(formatted).not.toContain("actions/setup-node@main");
  });

  it("reports unparseable and unsupported YAML constructs as unavailable", () => {
    const broken = "not a workflow\n\tbad-indent: true\n";
    expect(checkWorkflowContent(".github/workflows/broken.yml", broken).status).toBe("unavailable");

    const unbalanced = 'jobs:\n  a:\n    steps:\n      - run: "unterminated\n';
    expect(checkWorkflowContent(".github/workflows/quote.yml", unbalanced).status).toBe(
      "unavailable",
    );

    const dynamicAndFlow = [
      "jobs:",
      "  dynamic:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: $" + "{{ inputs.action }}",
      "      - uses: docker://alpine:3.20",
      `      - uses: actions/checkout@${SHA_A}`,
      "        with: { persist-credentials: false }",
    ].join("\n");
    const res = checkWorkflowContent(".github/workflows/dynamic.yml", dynamicAndFlow);
    expect(res.status).toBe("unavailable");
    expect(res.summary.unavailableConstructs).toBe(3);

    const missingDir = checkWorkflowDirectory(join(REPO_ROOT, ".does-not-exist-wf"), REPO_ROOT);
    expect(missingDir.passed).toBe(false);
    expect(missingDir.findings[0]?.status).toBe("unavailable");
  });

  it("passes all real repository workflows and wires check-workflows into ci.yml", () => {
    const report = checkWorkflowDirectory(join(REPO_ROOT, ".github/workflows"), REPO_ROOT);
    expect(report.passed).toBe(true);
    expect(report.filesChecked).toBeGreaterThanOrEqual(2);

    const ciYml = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciYml).toContain("node scripts/check-workflows.mjs");
    expect(ciYml).toContain("node scripts/verify-package-files.mjs");
    expect(ciYml).toContain("node scripts/generate-asset-manifest.mjs");
    expect(ciYml).toContain("node scripts/verify-fixtures-manifest.mjs");
  });
});

describe("Phase 109-1: package, WASM asset, and fixture manifest CI gates (#1272)", () => {
  it("detects missing required WASM runtime assets and unexpected extra files", () => {
    const coreRequired = ["dist/index.js", "dist/index.d.ts", ...REQUIRED_WASM_ASSETS];
    expect(validatePackedFileList("@vellum-sdk/core", [...coreRequired], coreRequired)).toEqual([]);

    const missingWasm = coreRequired.filter((f) => f !== "assets/wasm/vellum_core.wasm");
    const missingErrs = validatePackedFileList("@vellum-sdk/core", missingWasm, coreRequired);
    expect(missingErrs).toContain(
      "[@vellum-sdk/core] missing required file: assets/wasm/vellum_core.wasm",
    );

    const extraErrs = validatePackedFileList(
      "@vellum-sdk/core",
      [...coreRequired, "src/internal.ts", ".env.local"],
      coreRequired,
    );
    expect(extraErrs.some((e) => e.includes("src/internal.ts"))).toBe(true);
    expect(extraErrs.some((e) => e.includes(".env.local"))).toBe(true);

    expect(validatePackedFileList("@vellum-sdk/core", [], coreRequired)[0]).toContain(
      "missing build artifacts",
    );
  });

  it("fails when expected package directories are missing rather than skipping", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "vellum-pkg-miss-"));
    try {
      const report = verifyPackagesInDir(tempRoot, [
        { name: "core", dir: "packages/core", required: ["dist/index.js"] },
      ]);
      expect(report.passed).toBe(false);
      expect(report.errors[0]).toContain("missing package.json");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("fails asset manifest validation when build artifacts are missing or empty", () => {
    expect(validateAssetManifest({ schemaVersion: 1, sdkVersion: "0.2.0", assets: [] })).toEqual([
      "Missing WASM build artifacts: asset manifest is empty.",
    ]);

    const tempDir = mkdtempSync(join(tmpdir(), "vellum-wasm-gate-"));
    try {
      writeFileSync(join(tempDir, "pdfium.mjs"), "export default function(){}\n");
      const partial = buildAssetManifest(tempDir, "0.2.0");
      const partialErrors = validateAssetManifest(partial);
      expect(partialErrors.some((e) => e.includes("wasm/vellum_core.wasm"))).toBe(true);

      const missingRun = spawnSync(
        process.execPath,
        [join(REPO_ROOT, "scripts/generate-asset-manifest.mjs"), "--wasm-dir", join(tempDir, "no")],
        { encoding: "utf8" },
      );
      expect(missingRun.status).toBe(1);

      const completeDir = join(tempDir, "complete");
      mkdirSync(completeDir, { recursive: true });
      for (const relPath of REQUIRED_WASM_MANIFEST_PATHS) {
        writeFileSync(join(completeDir, relPath.replace("wasm/", "")), new Uint8Array([1, 2, 3]));
      }
      const completeManifest = buildAssetManifest(completeDir, "0.2.0");
      expect(validateAssetManifest(completeManifest)).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("detects both missing registered fixtures and unregistered extra fixtures", () => {
    const manifest = {
      fixtures: [
        {
          file: "required.pdf",
          purpose: "Test",
          source: "synthetic",
          redistribution: "MIT",
          piiReview: "approved-synthetic",
        },
        {
          file: "required.pdf",
          purpose: "Test",
          source: "synthetic",
          redistribution: "MIT",
          piiReview: "approved-synthetic",
        },
      ],
    };
    const errors = validateFixturesManifest(["extra.pdf"], manifest);
    expect(errors.some((e) => e.includes('Duplicate fixture manifest entry: "required.pdf"'))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes('"extra.pdf" is not registered'))).toBe(true);
    expect(
      errors.some((e) => e.includes('"required.pdf" is missing from fixtures directory')),
    ).toBe(true);
  });
});

describe("Phase 109-1: npm dependency audit failure handling (#1407)", () => {
  const REF_DATE = "2026-12-27";
  const VALID_NPM_EXCEPTION = {
    ecosystem: "npm",
    id: "GHSA-1111-2222-3333",
    ownerRole: "security-maintainer",
    approvalRef: "PR #999",
    reviewExpiresAt: "2027-06-01",
  };
  const EXPIRED_NPM_EXCEPTION = {
    ecosystem: "npm",
    id: "GHSA-1111-2222-3333",
    ownerRole: "security-maintainer",
    approvalRef: "PR #999",
    reviewExpiresAt: "2026-12-27",
  };

  const HIGH_ADVISORY_JSON = JSON.stringify({
    advisories: {
      "101": {
        id: 101,
        // biome-ignore lint/style/useNamingConvention: pnpm audit JSON schema field
        github_advisory_id: "GHSA-1111-2222-3333",
        cves: ["CVE-2026-1111"],
        severity: "high",
        // biome-ignore lint/style/useNamingConvention: pnpm audit JSON schema field
        module_name: "synthetic-pkg",
      },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 } },
  });

  it("distinguishes clean, vulnerable, excepted, expired-exception, and network-error outcomes", () => {
    const cleanJson = JSON.stringify({
      advisories: {},
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } },
    });
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 0,
        stdout: cleanJson,
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.passed);

    // Unexcepted high vulnerability fails policy
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: HIGH_ADVISORY_JSON,
        registryExceptions: [],
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.policyFailed);

    // Valid unexpired npm exception from audit-exceptions.json allows pass
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: HIGH_ADVISORY_JSON,
        registryExceptions: [VALID_NPM_EXCEPTION],
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.passed);

    // Due-today / expired exception fails policy
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: HIGH_ADVISORY_JSON,
        registryExceptions: [EXPIRED_NPM_EXCEPTION],
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.policyFailed);

    // Severity threshold configurable
    const moderateJson = JSON.stringify({
      advisories: {
        "102": {
          id: 102,
          // biome-ignore lint/style/useNamingConvention: pnpm audit JSON schema field
          github_advisory_id: "GHSA-4444-5555-6666",
          severity: "moderate",
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 1, high: 0, critical: 0 } },
    });
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 0,
        stdout: moderateJson,
        minSeverity: "high",
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.passed);
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: moderateJson,
        minSeverity: "moderate",
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.policyFailed);

    // Network/registry errors are distinct from policy_failed
    const networkJson = JSON.stringify({
      error: { code: "ENOTFOUND", summary: "registry unreachable" },
    });
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: networkJson,
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.error);
    expect(
      classifyPnpmAuditResult({
        executed: true,
        exitCode: 1,
        stdout: "",
        referenceDate: REF_DATE,
      }),
    ).toBe(AUDIT_STATUS.error);
  });

  it("ignores non-npm or incomplete exception records and fails CI summary cleanly", () => {
    const valid = getValidNpmExceptionIds(
      [
        VALID_NPM_EXCEPTION,
        EXPIRED_NPM_EXCEPTION,
        { ...VALID_NPM_EXCEPTION, id: "RUSTSEC-1", ecosystem: "cargo" },
        { ...VALID_NPM_EXCEPTION, id: "GHSA-NO-REF", approvalRef: "" },
      ],
      REF_DATE,
    );
    expect([...valid]).toEqual(["GHSA-1111-2222-3333"]);

    const summary = buildAuditSummary([
      { name: "js-audit", status: AUDIT_STATUS.policyFailed },
      { name: "rust-audit", status: AUDIT_STATUS.passed },
    ]);
    expect(summary.overall).toBe("failed");
    const md = formatAuditSummaryMarkdown(summary);
    expect(md).toContain("policy_failed");
    expect(md).not.toContain("synthetic-pkg");
    expect(md).not.toContain("GHSA-1111-2222-3333");

    const securityWorkflow = readFileSync(
      join(REPO_ROOT, ".github/workflows/security-audit.yml"),
      "utf8",
    );
    expect(securityWorkflow).toContain("--min-severity high");
    expect(securityWorkflow).toContain("--registry scripts/audit-exceptions.json");
  });
});
