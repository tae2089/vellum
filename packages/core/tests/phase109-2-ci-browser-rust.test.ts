import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkPrPathCoverage,
  DOCS_ONLY_SAMPLES,
  discoverSourceFolders,
  formatPrPathCoverageMarkdown,
  matchesWorkflowPath,
  parsePullRequestPaths,
} from "../../../scripts/check-pr-path-coverage.mjs";
import { checkWorkflowDirectory } from "../../../scripts/check-workflows.mjs";
import {
  buildExecutableMap,
  formatRustSummaryMarkdown,
  summarizeRustTestRun,
} from "../../../scripts/rust-release-summary.mjs";
import {
  ALL_REQUIRED_BROWSERS,
  BROWSER_STATUS,
  buildBrowserMatrixSummary,
  evaluateBrowserEntry,
  formatBrowserSummaryMarkdown,
} from "../../../scripts/security-browser-summary.mjs";

const REPO_ROOT = join(import.meta.dirname, "../../..");

function mockPwJson(
  expected: number,
  unexpected = 0,
  skipped = 0,
  flaky = 0,
  errors: unknown[] = [],
) {
  return JSON.stringify({
    stats: { expected, unexpected, skipped, flaky },
    errors,
    suites: [
      {
        title: "SECRET_TEST_TITLE_DO_NOT_LEAK",
        specs: [{ title: "sensitive-spec-name", file: "/Users/internal/secret.spec.ts" }],
      },
    ],
  });
}

describe("Phase 109-2: 3-browser security regression summary (#1209)", () => {
  it("passes only when chromium, webkit, and firefox all pass with >0 executed tests", () => {
    const summary = buildBrowserMatrixSummary([
      evaluateBrowserEntry({ browser: "chromium", exists: true, rawJson: mockPwJson(2, 0, 0) }),
      evaluateBrowserEntry({ browser: "webkit", exists: true, rawJson: mockPwJson(2, 0, 0) }),
      evaluateBrowserEntry({ browser: "firefox", exists: true, rawJson: mockPwJson(2, 0, 0) }),
    ]);

    expect(summary.overall).toBe("passed");
    expect(summary.totals).toEqual({ passed: 6, failed: 0, skipped: 0 });

    const md = formatBrowserSummaryMarkdown(summary);
    expect(md).toContain("| chromium | passed | 2 | 0 | 0 |");
    expect(md).toContain("| webkit | passed | 2 | 0 | 0 |");
    expect(md).toContain("| firefox | passed | 2 | 0 | 0 |");
    expect(md).not.toContain("SECRET_TEST_TITLE_DO_NOT_LEAK");
    expect(md).not.toContain("/Users/internal/secret.spec.ts");
  });

  it("fails overall status when any browser fails, runs zero tests, or is missing", () => {
    // 1) Single browser failure while remaining browsers still report counts
    const withFail = buildBrowserMatrixSummary([
      evaluateBrowserEntry({ browser: "chromium", exists: true, rawJson: mockPwJson(2, 0, 0) }),
      evaluateBrowserEntry({ browser: "webkit", exists: true, rawJson: mockPwJson(1, 1, 0) }),
      evaluateBrowserEntry({ browser: "firefox", exists: true, rawJson: mockPwJson(2, 0, 0) }),
    ]);
    expect(withFail.overall).toBe("failed");
    expect(withFail.browsers.find((b) => b.browser === "webkit")?.status).toBe(
      BROWSER_STATUS.failed,
    );
    expect(withFail.totals).toEqual({ passed: 5, failed: 1, skipped: 0 });

    // 2) Zero executed / skipped-only suite fails
    const zeroOnly = buildBrowserMatrixSummary([
      evaluateBrowserEntry({ browser: "chromium", exists: true, rawJson: mockPwJson(2, 0, 0) }),
      evaluateBrowserEntry({ browser: "webkit", exists: true, rawJson: mockPwJson(0, 0, 2) }),
      evaluateBrowserEntry({ browser: "firefox", exists: true, rawJson: mockPwJson(2, 0, 0) }),
    ]);
    expect(zeroOnly.overall).toBe("failed");
    expect(zeroOnly.browsers.find((b) => b.browser === "webkit")?.status).toBe(
      BROWSER_STATUS.zeroTests,
    );

    // 3) Missing required browser fails
    const missingBrowser = buildBrowserMatrixSummary([
      evaluateBrowserEntry({ browser: "chromium", exists: true, rawJson: mockPwJson(2, 0, 0) }),
      evaluateBrowserEntry({ browser: "firefox", exists: true, rawJson: mockPwJson(2, 0, 0) }),
    ]);
    expect(missingBrowser.overall).toBe("failed");
    expect(missingBrowser.browsers.find((b) => b.browser === "webkit")?.status).toBe(
      BROWSER_STATUS.missing,
    );
  });

  it("treats malformed JSON, top-level errors, and non-zero exit codes as error", () => {
    expect(
      evaluateBrowserEntry({ browser: "chromium", exists: true, rawJson: "not-json{" }).status,
    ).toBe(BROWSER_STATUS.error);
    expect(
      evaluateBrowserEntry({
        browser: "webkit",
        exists: true,
        rawJson: mockPwJson(2, 0, 0, 0, [{ message: "SECRET_STACK_TRACE" }]),
      }).status,
    ).toBe(BROWSER_STATUS.error);
    expect(
      evaluateBrowserEntry({
        browser: "firefox",
        exists: true,
        rawJson: mockPwJson(2, 0, 0),
        exitCode: 1,
      }).status,
    ).toBe(BROWSER_STATUS.error);

    const tempDir = mkdtempSync(join(tmpdir(), "vellum-sec-browser-"));
    try {
      const okFile = join(tempDir, "ok.json");
      writeFileSync(okFile, mockPwJson(2, 0, 0));
      const run = spawnSync(
        process.execPath,
        [
          join(REPO_ROOT, "scripts/security-browser-summary.mjs"),
          "--required",
          ALL_REQUIRED_BROWSERS.join(","),
          "--result",
          `chromium=${okFile}`,
          "--result",
          `webkit=${okFile}`,
        ],
        { encoding: "utf8" },
      );
      expect(run.status).toBe(1);
      expect(run.stdout).toContain("| firefox | missing | 0 | 0 | 0 |");
      expect(run.stdout).not.toContain("SECRET_TEST_TITLE_DO_NOT_LEAK");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("wires scheduled 3-browser run without public artifact upload and keeps PR check", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/security-audit.yml"), "utf8");
    expect(workflow).toContain("security-e2e-scheduled:");
    expect(workflow).toContain("--project=chromium");
    expect(workflow).toContain("--project=webkit");
    expect(workflow).toContain("--project=firefox");
    expect(workflow).toContain("--trace=off");
    expect(workflow).not.toContain("actions/upload-artifact");
    expect(checkWorkflowDirectory(join(REPO_ROOT, ".github/workflows"), REPO_ROOT).passed).toBe(
      true,
    );
  });
});

describe("Phase 109-2: source PR path triggers and drift check (#1270)", () => {
  it("matches packages/** and crates/** while skipping docs-only PR paths", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/security-audit.yml"), "utf8");
    const paths = parsePullRequestPaths(workflow);
    expect(paths).toContain("packages/**");
    expect(paths).toContain("crates/**");
    expect(matchesWorkflowPath("packages/**", "packages/core/src/index.ts")).toBe(true);
    expect(matchesWorkflowPath("crates/**", "crates/vellum-core/src/lib.rs")).toBe(true);
    for (const docPath of DOCS_ONLY_SAMPLES) {
      expect(paths.some((p) => matchesWorkflowPath(p, docPath))).toBe(false);
    }

    const sourceFolders = discoverSourceFolders(REPO_ROOT);
    const report = checkPrPathCoverage({ workflowYaml: workflow, sourceFolders });
    expect(report.passed).toBe(true);
    expect(report.uncoveredFolders).toEqual([]);
    expect(report.stalePatterns).toEqual([]);
    expect(report.matchedDocsSamples).toEqual([]);
    expect(formatPrPathCoverageMarkdown(report)).toContain("skips browser regressions by design");
  });

  it("detects uncovered source folders, stale patterns, and wrongly matched docs paths", () => {
    const driftedYaml = [
      "on:",
      "  pull_request:",
      "    paths:",
      '      - "packages/core/**"',
      '      - "packages/removed-pkg/**"',
      '      - "docs/**"',
    ].join("\n");

    const report = checkPrPathCoverage({
      workflowYaml: driftedYaml,
      sourceFolders: ["packages/core", "packages/ui", "crates/vellum-core"],
    });
    expect(report.passed).toBe(false);
    expect(report.uncoveredFolders).toEqual(["packages/ui", "crates/vellum-core"]);
    expect(report.stalePatterns).toEqual(["packages/removed-pkg/**"]);
    expect(report.matchedDocsSamples).toEqual(["docs/CI_SECURITY.md", "docs/DEVELOPMENT.md"]);
  });
});

describe("Phase 109-2: Rust release workspace test summary (#1297)", () => {
  const MOCK_METADATA = [
    JSON.stringify({
      reason: "compiler-artifact",
      // biome-ignore lint/style/useNamingConvention: cargo JSON message schema field
      package_id: "path+file:///repo/crates/vellum-core#vellum-core@0.2.0",
      target: { name: "vellum_core", kind: ["lib"] },
      executable: "/cache/release/deps/vellum_core-aaa111",
    }),
    JSON.stringify({
      reason: "compiler-artifact",
      // biome-ignore lint/style/useNamingConvention: cargo JSON message schema field
      package_id: "path+file:///repo/crates/vellum-core#vellum-core@0.2.0",
      target: { name: "annotation_limits", kind: ["test"] },
      executable: "/cache/release/deps/annotation_limits-bbb222",
    }),
    JSON.stringify({
      reason: "compiler-artifact",
      // biome-ignore lint/style/useNamingConvention: cargo JSON message schema field
      package_id: "path+file:///repo/crates/vellum-wasm#vellum-wasm@0.2.0",
      target: { name: "vellum_wasm", kind: ["staticlib", "rlib"] },
      executable: "/cache/release/deps/vellum_wasm-ccc333",
    }),
    JSON.stringify({
      reason: "compiler-artifact",
      // biome-ignore lint/style/useNamingConvention: cargo JSON message schema field
      package_id: "path+file:///repo/crates/vellum-wasm#vellum-wasm@0.2.0",
      target: { name: "annotation_limits", kind: ["test"] },
      executable: "/cache/release/deps/annotation_limits-ddd444",
    }),
  ].join("\n");

  const MOCK_STDERR = [
    "     Running unittests src/lib.rs (/cache/release/deps/vellum_core-aaa111)",
    "     Running tests/annotation_limits.rs (/cache/release/deps/annotation_limits-bbb222)",
    "   Doc-tests vellum_core",
    "     Running unittests src/lib.rs (/cache/release/deps/vellum_wasm-ccc333)",
    "     Running tests/annotation_limits.rs (/cache/release/deps/annotation_limits-ddd444)",
    "   Doc-tests vellum_wasm",
  ].join("\n");

  const MOCK_STDOUT_OK = [
    "test secret_internal_case_name ... ok",
    "test result: ok. 120 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.10s",
    "test result: ok. 8 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s",
    "test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
    "test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
    "test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s",
    "test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
  ].join("\n");

  it("attributes unit/integration results per crate and distinguishes dev vs release", () => {
    const map = buildExecutableMap(MOCK_METADATA);
    expect(map.get("/cache/release/deps/annotation_limits-bbb222")?.crateName).toBe("vellum-core");
    expect(map.get("/cache/release/deps/annotation_limits-ddd444")?.crateName).toBe("vellum-wasm");

    const devRun = summarizeRustTestRun({
      profile: "dev",
      exitCode: 0,
      stdout: MOCK_STDOUT_OK,
      stderr: MOCK_STDERR,
      metadataJsonl: MOCK_METADATA,
    });
    const relRun = summarizeRustTestRun({
      profile: "release",
      exitCode: 0,
      stdout: MOCK_STDOUT_OK,
      stderr: MOCK_STDERR,
      metadataJsonl: MOCK_METADATA,
    });

    expect(devRun.status).toBe("passed");
    expect(relRun.status).toBe("passed");
    expect(relRun.crates[0]?.counts.unit.passed).toBe(120);
    expect(relRun.crates[0]?.counts.integration.passed).toBe(8);
    expect(relRun.crates[1]?.counts.unit.passed).toBe(5);
    expect(relRun.crates[1]?.counts.integration.passed).toBe(3);

    const md = formatRustSummaryMarkdown([devRun, relRun]);
    expect(md).toContain("| dev | vellum-core |");
    expect(md).toContain("| release | vellum-wasm |");
    expect(md).not.toContain("secret_internal_case_name");
    expect(md).not.toContain("/cache/release/deps");
  });

  it("fails on test failure, aborted binary, missing crate, zero tests, or non-zero exit", () => {
    const failedStdout = MOCK_STDOUT_OK.replace(
      "test result: ok. 3 passed; 0 failed;",
      "test result: FAILED. 2 passed; 1 failed;",
    );
    const failed = summarizeRustTestRun({
      profile: "release",
      exitCode: 101,
      stdout: failedStdout,
      stderr: MOCK_STDERR,
      metadataJsonl: MOCK_METADATA,
    });
    expect(failed.status).toBe("failed");
    expect(failed.reasons).toContain("test_failed");
    expect(failed.reasons).toContain("nonzero_exit");

    // Aborted target (header count != result count, e.g. panic = "abort")
    const abortedStdout = MOCK_STDOUT_OK.split("\n").slice(0, 5).join("\n");
    const aborted = summarizeRustTestRun({
      profile: "release",
      exitCode: 101,
      stdout: abortedStdout,
      stderr: MOCK_STDERR,
      metadataJsonl: MOCK_METADATA,
    });
    expect(aborted.status).toBe("failed");
    expect(aborted.reasons).toContain("aborted_or_missing_result");

    // Missing integration tests in vellum-wasm
    const zeroIntStdout = MOCK_STDOUT_OK.replace(
      "test result: ok. 3 passed; 0 failed;",
      "test result: ok. 0 passed; 0 failed;",
    );
    const zeroInt = summarizeRustTestRun({
      profile: "release",
      exitCode: 0,
      stdout: zeroIntStdout,
      stderr: MOCK_STDERR,
      metadataJsonl: MOCK_METADATA,
    });
    expect(zeroInt.status).toBe("failed");
    expect(zeroInt.reasons).toContain("missing_integration_tests:vellum-wasm");

    // Non-zero exit even if parsed counts look ok
    const badExit = summarizeRustTestRun({
      profile: "release",
      exitCode: 1,
      stdout: MOCK_STDOUT_OK,
      stderr: MOCK_STDERR,
      metadataJsonl: MOCK_METADATA,
    });
    expect(badExit.status).toBe("failed");
    expect(badExit.reasons).toContain("nonzero_exit");

    // Empty run fails
    const empty = summarizeRustTestRun({
      profile: "release",
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    expect(empty.status).toBe("failed");
    expect(empty.reasons).toContain("no_targets_executed");
    expect(empty.reasons).toContain("missing_crate:vellum-core");
    expect(empty.reasons).toContain("missing_crate:vellum-wasm");
  });

  it("keeps #952 release profile settings and wires scheduled cargo release command", () => {
    const cargoToml = readFileSync(join(REPO_ROOT, "Cargo.toml"), "utf8");
    expect(cargoToml).toContain("[profile.release]");
    expect(cargoToml).toContain("overflow-checks = true");
    expect(cargoToml).toContain('panic = "abort"');

    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/security-audit.yml"), "utf8");
    expect(workflow).toContain("cargo test --workspace --release --locked --no-fail-fast");
    expect(workflow).toContain("scripts/rust-release-summary.mjs");
  });
});
