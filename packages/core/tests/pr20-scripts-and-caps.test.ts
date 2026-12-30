import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanupE2eArtifacts } from "../../../scripts/cleanup-e2e-artifacts.mjs";
import { formatShareableBenchReport } from "../../../scripts/format-bench-share.mjs";
import { buildAssetManifest } from "../../../scripts/generate-asset-manifest.mjs";
import { generateSbomData } from "../../../scripts/generate-sbom.mjs";
import { summarizePageJumps } from "../../../scripts/perf-bench-samples.mjs";
import { validateFixturesManifest } from "../../../scripts/verify-fixtures-manifest.mjs";
import { validatePackedFileList } from "../../../scripts/verify-package-files.mjs";
import { enMessages, koMessages } from "../src/index.js";

describe("PR 20 CI, supply-chain scripts & limits (#856–#858, #951, #978, #992–#993)", () => {
  it("validates packed SDK file lists (#856)", () => {
    expect(
      validatePackedFileList(
        "@vellum-sdk/core",
        ["dist/index.js", "dist/index.d.ts", "package.json"],
        ["dist/index.js", "dist/index.d.ts"],
      ),
    ).toEqual([]);
    expect(
      validatePackedFileList(
        "@vellum-sdk/core",
        ["dist/index.js", "src/secret.ts"],
        ["dist/index.js", "dist/index.d.ts"],
      ).length,
    ).toBe(2);
  });

  it("builds deterministic WASM asset manifests without absolute paths (#857)", () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-asset-"));
    try {
      writeFileSync(join(dir, "vellum_core.wasm"), new Uint8Array([1, 2, 3, 4]));
      const m1 = buildAssetManifest(dir, "0.2.0");
      const m2 = buildAssetManifest(dir, "0.2.0");
      expect(m1).toEqual(m2);
      expect(m1.assets[0]?.path).toBe("wasm/vellum_core.wasm");
      expect(m1.assets[0]?.source).toBe("crates/vellum-wasm");
      expect(JSON.stringify(m1)).not.toContain(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates E2E fixtures manifest registration & required review fields (#858)", () => {
    const ok = validateFixturesManifest(["a.pdf"], {
      fixtures: [
        {
          file: "a.pdf",
          purpose: "test",
          source: "synthetic",
          redistribution: "MIT",
          piiReview: "approved",
        },
      ],
    });
    expect(ok).toEqual([]);

    const missing = validateFixturesManifest(["a.pdf", "b.pdf"], {
      fixtures: [{ file: "a.pdf", purpose: "" }],
    });
    expect(missing.length).toBeGreaterThanOrEqual(2);
  });

  it("generates JS + Cargo SBOM cleanly without local paths (#978)", () => {
    const sbom = generateSbomData({
      rootPkg: { version: "0.2.0", devDependencies: { vitest: "^5.1.2" } },
      cargoLockText: '[[package]]\nname = "vellum-core"\nversion = "0.2.0"\n',
    });
    expect(sbom.bomFormat).toBe("VellumSBOM");
    expect(sbom.components.some((c: { name: string }) => c.name === "vitest")).toBe(true);
    expect(sbom.components.some((c: { name: string }) => c.name === "vellum-core")).toBe(true);
  });

  it("strips paths/errors from shareable benchmark reports (#992)", () => {
    const share = formatShareableBenchReport({
      results: [
        {
          browser: "chromium",
          pdf500: { ttfpMs: 120, jumpP95Ms: 45, plainMs: 12 },
          highRes: { localTtfpMs: 300 },
          secretPath: "/Users/private/secret.pdf",
        },
      ],
    });
    const text = JSON.stringify(share);
    expect(text).not.toContain("secret.pdf");
    expect(text).not.toContain("/Users/private");
    expect(share.entries.some((e: { metric: string }) => e.metric === "pdf500_ttfp")).toBe(true);
    expect(share.entries).toContainEqual(
      expect.objectContaining({ metric: "pdf500_jump_p95", value: 45 }),
    );
  });

  it("retains the four PDF jumps and reports their observed maximum #4280", () => {
    const samples = [
      { page: 125, elapsedMs: 3, canvasReadyBeforeJump: false },
      { page: 250, elapsedMs: 24, canvasReadyBeforeJump: true },
      { page: 375, elapsedMs: 12, canvasReadyBeforeJump: false },
      { page: 500, elapsedMs: 8, canvasReadyBeforeJump: false },
    ];
    const summary = summarizePageJumps(samples);
    expect(summary).toEqual({
      jumpSamples: samples,
      jumpSampleCount: 4,
      jumpAvgMs: 12,
      jumpMaxMs: 24,
      jumpPreparation: { freshBrowserContext: true, initialPageRendered: true, warmupJumps: 0 },
    });
    const shared = formatShareableBenchReport({
      results: [{ browser: "chromium", pdf500: { ...summary, ttfpMs: 100, plainMs: 10 } }],
    });
    expect(shared.entries).toContainEqual(
      expect.objectContaining({ metric: "pdf500_jump_max", value: 24 }),
    );
    expect(JSON.stringify(shared)).not.toContain("jumpSamples");
  });

  it("dry-runs by default and selectively removes E2E artifact folders on confirm (#993)", () => {
    const root = mkdtempSync(join(tmpdir(), "vellum-e2e-clean-"));
    try {
      const r1 = join(root, "run-1");
      const r2 = join(root, "run-active");
      writeFileSync(r1, "tmp");
      writeFileSync(r2, "active");

      const dry = cleanupE2eArtifacts(root, { confirm: false, activeRuns: ["run-active"] });
      expect(dry.targets).toEqual([r1]);
      expect(dry.deleted).toEqual([]);

      const real = cleanupE2eArtifacts(root, { confirm: true, activeRuns: ["run-active"] });
      expect(real.deleted).toEqual([r1]);
      const after = cleanupE2eArtifacts(root, { confirm: false, activeRuns: ["run-active"] });
      expect(after.targets).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("provides ko/en annotation limit exceeded messages (#951)", () => {
    expect(enMessages.ui.annotationLimitExceeded.length).toBeGreaterThan(10);
    expect(koMessages.ui.annotationLimitExceeded.length).toBeGreaterThan(10);
  });
});
