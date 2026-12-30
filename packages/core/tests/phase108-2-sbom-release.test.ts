import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { diffSboms, formatSbomDiff } from "../../../scripts/diff-sbom.mjs";
import {
  generateSbomData,
  isSemverRange,
  verifySbomCompleteness,
} from "../../../scripts/generate-sbom.mjs";
import { parsePdfiumPin } from "../../../scripts/sbom-utils.mjs";
import {
  formatReleaseVersionSummary,
  verifyReleaseVersions,
} from "../../../scripts/verify-release-versions.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const SYNTHETIC_PNPM_LOCK = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      vitest:
        specifier: ^5.1.2
        version: 5.1.2(vite@6.4.6)

  packages/core:
    dependencies:
      saxes:
        specifier: ^6.0.0
        version: 6.0.0
    devDependencies:
      typescript:
        specifier: ^5.8.2
        version: 5.9.3

  packages/ui:
    dependencies:
      '@vellum-sdk/core':
        specifier: workspace:*
        version: link:../core
      lit:
        specifier: ^3.2.1
        version: 3.3.3
    devDependencies:
      typescript:
        specifier: ^5.8.2
        version: 5.9.3

  packages/react:
    dependencies:
      '@vellum-sdk/ui':
        specifier: workspace:*
        version: link:../ui
    devDependencies:
      react:
        specifier: ^19.0.0
        version: 19.3.1

  packages/vue:
    dependencies:
      '@vellum-sdk/ui':
        specifier: workspace:*
        version: link:../ui
    devDependencies:
      vue:
        specifier: ^3.5.13
        version: 3.5.48(typescript@5.9.3)

snapshots:

  saxes@6.0.0:
    dependencies:
      xmlchars: 2.2.0

  xmlchars@2.2.0: {}

  lit@3.3.3:
    dependencies:
      lit-html: 3.3.3

  lit-html@3.3.3: {}

  typescript@5.9.3: {}

  react@19.3.1: {}

  vue@3.5.48(typescript@5.9.3): {}
`;

const SYNTHETIC_CARGO_LOCK = `version = 4

[[package]]
name = "vellum-core"
version = "0.2.0"
dependencies = [
 "rand_chacha",
 "serde",
]

[[package]]
name = "serde"
version = "1.0.230"

[[package]]
name = "rand_chacha"
version = "0.3.1"
`;

const SYNTHETIC_BUILD_WASM_SH = `#!/usr/bin/env bash
PDFIUM_TAG="chromium/8230"
PDFIUM_VERSION="162.0.8230.0"
PDFIUM_SHA256="d745eed8ab8e8c966936a92f63c7f575d60e291abb52291ebbee6c860c465560"
curl -fsSL "https://github.com/bblanchon/pdfium-binaries/releases/download/\${PDFIUM_TAG}/pdfium-wasm.tgz"
`;

const SYNTHETIC_PUBLISHED_PKGS = [
  {
    path: "packages/core",
    pkg: { name: "@vellum-sdk/core", version: "0.2.0", dependencies: { saxes: "^6.0.0" } },
  },
  {
    path: "packages/ui",
    pkg: {
      name: "@vellum-sdk/ui",
      version: "0.2.0",
      dependencies: { "@vellum-sdk/core": "workspace:*", lit: "^3.2.1" },
    },
  },
  {
    path: "packages/react",
    pkg: {
      name: "@vellum-sdk/react",
      version: "0.2.0",
      dependencies: { "@vellum-sdk/ui": "workspace:*" },
      peerDependencies: { react: "^18.0.0 || ^19.0.0" },
    },
  },
  {
    path: "packages/vue",
    pkg: {
      name: "@vellum-sdk/vue",
      version: "0.2.0",
      dependencies: { "@vellum-sdk/ui": "workspace:*" },
      peerDependencies: { vue: "^3.4.0" },
    },
  },
];

describe("Phase 108-2 SBOM enrichment (#1271)", () => {
  it("records transitive runtime deps, exact lockfile versions, dev separation, and PDFium origin", () => {
    const sbom = generateSbomData({
      rootPkg: { version: "0.2.0", devDependencies: { vitest: "^5.1.2" } },
      cargoLockText: SYNTHETIC_CARGO_LOCK,
      pnpmLockText: SYNTHETIC_PNPM_LOCK,
      publishedPackages: SYNTHETIC_PUBLISHED_PKGS,
      cargoManifests: [
        {
          packageName: "vellum-core",
          tomlText:
            '[package]\nname = "vellum-core"\n[dependencies]\nserde.workspace = true\n[dev-dependencies]\nrand_chacha = "0.3"\n',
        },
      ],
      buildWasmShText: SYNTHETIC_BUILD_WASM_SH,
    });

    expect(sbom.bomFormat).toBe("VellumSBOM");
    expect(sbom.specVersion).toBe("1.1");

    const coreEntry = sbom.publishedPackages.find(
      (p: { name: string }) => p.name === "@vellum-sdk/core",
    );
    expect(coreEntry.runtimeDependencies).toEqual([
      { ecosystem: "npm", name: "saxes", version: "6.0.0", scope: "runtime", relation: "direct" },
      {
        ecosystem: "npm",
        name: "xmlchars",
        version: "2.2.0",
        scope: "runtime",
        relation: "transitive",
      },
    ]);

    const reactEntry = sbom.publishedPackages.find(
      (p: { name: string }) => p.name === "@vellum-sdk/react",
    );
    expect(
      reactEntry.runtimeDependencies.some(
        (d: { name: string; version: string }) => d.name === "lit-html" && d.version === "3.3.3",
      ),
    ).toBe(true);
    expect(reactEntry.devDependencies.some((d: { name: string }) => d.name === "react")).toBe(true);

    const vitest = sbom.components.find((c: { name: string }) => c.name === "vitest");
    expect(vitest.version).toBe("5.1.2");
    expect(vitest.scope).toBe("dev");

    const serde = sbom.components.find((c: { name: string }) => c.name === "serde");
    expect(serde.scope).toBe("runtime");
    const randChacha = sbom.components.find((c: { name: string }) => c.name === "rand_chacha");
    expect(randChacha.scope).toBe("dev");

    expect(sbom.pdfium).toMatchObject({
      ecosystem: "native",
      name: "pdfium",
      version: "162.0.8230.0",
      tag: "chromium/8230",
      scope: "runtime",
    });
    expect(sbom.pdfium.source).toContain("pdfium-binaries");

    for (const comp of sbom.components) {
      if (comp.scope === "runtime") {
        expect(isSemverRange(comp.version)).toBe(false);
      }
    }

    const check = verifySbomCompleteness(sbom, {
      expectedPublishedPackages: sbom.publishedPackages,
    });
    expect(check).toEqual({ ok: true, errors: [] });
  });

  it("fails verification when a published runtime dependency, exact version, or PDFium is missing", () => {
    const sbom = generateSbomData({
      rootPkg: { version: "0.2.0" },
      cargoLockText: SYNTHETIC_CARGO_LOCK,
      pnpmLockText: SYNTHETIC_PNPM_LOCK,
      publishedPackages: SYNTHETIC_PUBLISHED_PKGS,
      buildWasmShText: SYNTHETIC_BUILD_WASM_SH,
    });

    const broken = {
      ...sbom,
      components: sbom.components
        .filter((c: { name: string }) => c.name !== "xmlchars" && c.name !== "pdfium")
        .map((c: { name: string; version: string }) =>
          c.name === "saxes" ? { ...c, version: "^6.0.0" } : c,
        ),
    };

    const result = verifySbomCompleteness(broken, {
      expectedPublishedPackages: sbom.publishedPackages,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e: string) => e.includes("xmlchars"))).toBe(true);
    expect(result.errors.some((e: string) => e.includes("pdfium"))).toBe(true);
    expect(result.errors.some((e: string) => e.includes("range"))).toBe(true);
  });

  it("generates and verifies the real repository SBOM with exact versions and PDFium pin", () => {
    const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
    const cargoLockText = readFileSync(join(REPO_ROOT, "Cargo.lock"), "utf8");
    const pnpmLockText = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    const buildWasmShText = readFileSync(join(REPO_ROOT, "native/build-wasm.sh"), "utf8");
    const publishedPackages = ["core", "ui", "react", "vue"].map((name) => ({
      path: `packages/${name}`,
      pkg: JSON.parse(readFileSync(join(REPO_ROOT, `packages/${name}/package.json`), "utf8")),
    }));

    const sbom = generateSbomData({
      rootPkg,
      cargoLockText,
      pnpmLockText,
      buildWasmShText,
      publishedPackages,
    });

    const pin = parsePdfiumPin(buildWasmShText);
    expect(pin?.version).toBe("162.0.8230.0");
    expect(sbom.pdfium?.version).toBe(pin?.version);
    expect(
      verifySbomCompleteness(sbom, { expectedPublishedPackages: sbom.publishedPackages }),
    ).toEqual({ ok: true, errors: [] });
  });
});

describe("Phase 108-2 SBOM diff (#1107)", () => {
  const baseSbom = {
    bomFormat: "VellumSBOM",
    specVersion: "1.1",
    releaseVersion: "0.2.0",
    components: [
      { ecosystem: "npm", name: "lit", version: "3.3.2" },
      { ecosystem: "npm", name: "magic-string", version: "0.30.21" },
      { ecosystem: "npm", name: "magic-string", version: "1.5.3" },
      { ecosystem: "cargo", name: "serde", version: "1.0.229" },
      { ecosystem: "native", name: "pdfium", version: "162.0.8230.0" },
    ],
  };

  it("ignores order-only changes and classifies additions, removals, and changes per ecosystem", () => {
    const reordered = {
      ...baseSbom,
      releaseVersion: "0.2.1",
      components: [...baseSbom.components].reverse(),
    };
    const unchanged = diffSboms(baseSbom, reordered);
    expect(unchanged.status).toBe("unchanged");
    expect(unchanged.totalChanges).toBe(0);

    const candidate = {
      ...baseSbom,
      releaseVersion: "0.3.0",
      components: [
        { ecosystem: "npm", name: "lit", version: "3.3.3" },
        { ecosystem: "npm", name: "magic-string", version: "0.30.21" },
        { ecosystem: "npm", name: "magic-string", version: "1.5.3" },
        { ecosystem: "npm", name: "magic-string", version: "2.0.0" },
        { ecosystem: "cargo", name: "serde", version: "1.0.229" },
        { ecosystem: "cargo", name: "sha2", version: "0.10.9" },
      ],
    };

    const diff = diffSboms(baseSbom, candidate);
    expect(diff.status).toBe("changed");
    expect(diff.ecosystems.npm.changed).toEqual([{ name: "lit", from: "3.3.2", to: "3.3.3" }]);
    expect(diff.ecosystems.npm.added).toEqual([{ name: "magic-string", version: "2.0.0" }]);
    expect(diff.ecosystems.npm.removed).toEqual([]);
    expect(diff.ecosystems.cargo.added).toEqual([{ name: "sha2", version: "0.10.9" }]);
    expect(diff.ecosystems.native.removed).toEqual([{ name: "pdfium", version: "162.0.8230.0" }]);
    expect(formatSbomDiff(diff)).toContain("+ magic-string@2.0.0");
  });

  it("does not arbitrarily merge ambiguous multi-version updates", () => {
    const multiBase = {
      ...baseSbom,
      components: [
        { ecosystem: "npm", name: "dup-pkg", version: "1.0.0" },
        { ecosystem: "npm", name: "dup-pkg", version: "2.0.0" },
      ],
    };
    const multiCand = {
      ...baseSbom,
      components: [
        { ecosystem: "npm", name: "dup-pkg", version: "1.1.0" },
        { ecosystem: "npm", name: "dup-pkg", version: "2.1.0" },
      ],
    };
    const diff = diffSboms(multiBase, multiCand);
    expect(diff.ecosystems.npm.changed).toEqual([]);
    expect(diff.ecosystems.npm.removed).toEqual([
      { name: "dup-pkg", version: "1.0.0" },
      { name: "dup-pkg", version: "2.0.0" },
    ]);
    expect(diff.ecosystems.npm.added).toEqual([
      { name: "dup-pkg", version: "1.1.0" },
      { name: "dup-pkg", version: "2.1.0" },
    ]);
  });

  it("reports comparison unavailable (not no changes) for malformed/missing fields and exits non-zero", () => {
    const res = diffSboms(baseSbom, { bomFormat: "Wrong", components: [] });
    expect(res.status).toBe("unavailable");
    expect(res.verdictKo).toBe("비교 불가");
    expect(res.totalChanges).toBeNull();
    expect(formatSbomDiff(res)).toContain("비교 불가");

    const dir = mkdtempSync(join(tmpdir(), "vellum-sbom-diff-"));
    try {
      const baseFile = join(dir, "base.json");
      const badFile = join(dir, "bad.json");
      writeFileSync(baseFile, JSON.stringify(baseSbom), "utf8");
      writeFileSync(badFile, "{not valid json", "utf8");
      expect(() =>
        execFileSync(
          "node",
          [
            join(REPO_ROOT, "scripts/diff-sbom.mjs"),
            "--baseline",
            baseFile,
            "--candidate",
            badFile,
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Phase 108-2 release version cross-check (#1210)", () => {
  const makeArtifacts = (overrides = {}) => ({
    "sdk-core": { name: "@vellum-sdk/core", version: "0.2.0" },
    "sdk-ui": { name: "@vellum-sdk/ui", version: "0.2.0" },
    "sdk-react": { name: "@vellum-sdk/react", version: "0.2.0" },
    "sdk-angular": { name: "@vellum-sdk/angular", version: "0.2.0" },
    "sdk-svelte": { name: "@vellum-sdk/svelte", version: "0.2.0" },
    "sdk-vue": { name: "@vellum-sdk/vue", version: "0.2.0" },
    "asset-manifest": { schemaVersion: 1, sdkVersion: "0.2.0", assets: [] },
    sbom: { bomFormat: "VellumSBOM", specVersion: "1.1", releaseVersion: "0.2.0" },
    ...overrides,
  });

  it("passes when all 6 SDK packages, asset manifest, and SBOM match expected version", () => {
    const result = verifyReleaseVersions({ expectedVersion: "0.2.0", artifacts: makeArtifacts() });
    expect(result.ok).toBe(true);
    expect(result.overall).toBe("match");
    expect(result.overallKo).toBe("일치");
    const summary = formatReleaseVersionSummary(result);
    expect(summary).toContain("sdk-core: match (일치)");
    expect(summary).toContain("asset-manifest: match (일치)");
    expect(summary).toContain("sbom: match (일치)");
    expect(summary).toContain("overall: match (일치)");
  });

  it("detects stale release mix-in as mismatch", () => {
    const result = verifyReleaseVersions({
      expectedVersion: "0.2.0",
      artifacts: makeArtifacts({
        "asset-manifest": { schemaVersion: 1, sdkVersion: "0.1.9", assets: [] },
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.overall).toBe("mismatch");
    expect(result.overallKo).toBe("불일치");
    const item = result.items.find((i: { artifact: string }) => i.artifact === "asset-manifest");
    expect(item.verdict).toBe("mismatch");
  });

  it("fails with unavailable when required artifact or version info is missing and hides paths", () => {
    const result = verifyReleaseVersions({
      expectedVersion: "0.2.0",
      artifacts: makeArtifacts({ sbom: null, "sdk-vue": { name: "@vellum-sdk/vue" } }),
    });
    expect(result.ok).toBe(false);
    expect(result.overall).toBe("unavailable");
    expect(result.overallKo).toBe("확인 불가");

    const dir = mkdtempSync(join(tmpdir(), "vellum-rel-ver-"));
    try {
      const manifestPath = join(dir, "secret-manifest.json");
      writeFileSync(
        manifestPath,
        JSON.stringify({ schemaVersion: 1, sdkVersion: "0.2.0", assets: [] }),
        "utf8",
      );
      let stdout = "";
      try {
        execFileSync(
          "node",
          [
            join(REPO_ROOT, "scripts/verify-release-versions.mjs"),
            "--expected",
            "0.2.0",
            "--manifest",
            manifestPath,
          ],
          { encoding: "utf8", stdio: "pipe" },
        );
      } catch (err) {
        stdout = (err as { stdout?: string }).stdout ?? "";
      }
      expect(stdout).toContain("sbom: unavailable (확인 불가)");
      expect(stdout).not.toContain(dir);
      expect(stdout).not.toContain("secret-manifest.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
