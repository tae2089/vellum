import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatPreflightReport,
  OPTIONAL_HWP_WASM_FILES,
  parsePreflightArgs,
  REQUIRED_BUILD_OUTPUTS,
  REQUIRED_DUAL_WASM_FILES,
  runE2ePreflight,
} from "../../../scripts/e2e-preflight.mjs";
import {
  assertNoSymlinks,
  assertRequestsUnderBasePath,
  copySelfHostAssets,
  normalizeBasePath,
  startSelfHostServer,
} from "../../../scripts/verify-selfhost-subpath.mjs";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeDummyFile(filePath: string, content = "ok"): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function seedReadyCheckout(rootDir: string, includeHwp = false): void {
  writeDummyFile(path.join(rootDir, "node_modules/@playwright/test/package.json"), "{}");
  for (const rel of REQUIRED_BUILD_OUTPUTS) {
    writeDummyFile(path.join(rootDir, rel), "built");
  }
  for (const wasm of REQUIRED_DUAL_WASM_FILES) {
    writeDummyFile(path.join(rootDir, "packages/core/assets/wasm", wasm), "wasm");
  }
  if (includeHwp) {
    for (const hwp of OPTIONAL_HWP_WASM_FILES) {
      writeDummyFile(path.join(rootDir, "packages/core/assets/wasm", hwp), "hwp");
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 109-4: self-host subpath verification (#1317)", () => {
  it("normalizes root and subpath base paths", () => {
    expect(normalizeBasePath("/")).toBe("/");
    expect(normalizeBasePath("vellum")).toBe("/vellum/");
    expect(normalizeBasePath("/vellum")).toBe("/vellum/");
    expect(normalizeBasePath("/vellum/")).toBe("/vellum/");
  });

  it("copies dual-WASM and optional HWP assets as real files without symlinks", () => {
    const src = makeTempDir("vellum-src-wasm-");
    const target = makeTempDir("vellum-dst-assets-");
    for (const file of [...REQUIRED_DUAL_WASM_FILES, ...OPTIONAL_HWP_WASM_FILES]) {
      writeDummyFile(path.join(src, file), `bytes-${file}`);
    }
    const copied = copySelfHostAssets({ sourceWasmDir: src, targetAssetsDir: target });
    expect(copied).toHaveLength(REQUIRED_DUAL_WASM_FILES.length + OPTIONAL_HWP_WASM_FILES.length);
    expect(() => assertNoSymlinks(target)).not.toThrow();

    // Missing required dual-WASM throws.
    const emptySrc = makeTempDir("vellum-empty-wasm-");
    expect(() =>
      copySelfHostAssets({ sourceWasmDir: emptySrc, targetAssetsDir: makeTempDir("vellum-dst2-") }),
    ).toThrow(/Missing required dual-WASM asset/);
  });

  it("detects symlinks inside self-host directories", () => {
    const dir = makeTempDir("vellum-sym-");
    const target = path.join(dir, "real.txt");
    const link = path.join(dir, "link.txt");
    writeDummyFile(target, "data");
    symlinkSync(target, link);
    expect(() => assertNoSymlinks(dir)).toThrow(/Unexpected symlink/);
  });

  it("asserts runtime requests remain strictly under the configured base path", () => {
    const origin = "http://127.0.0.1:9999";
    expect(
      assertRequestsUnderBasePath(
        [
          `${origin}/vellum/`,
          `${origin}/vellum/assets/pdf-worker.js`,
          `${origin}/vellum/vellum-assets/wasm/pdfium.wasm`,
          "blob:http://127.0.0.1:9999/abc",
        ],
        origin,
        "/vellum/",
      ),
    ).toEqual({ ok: true, violations: [] });

    const leaked = assertRequestsUnderBasePath(
      [`${origin}/vellum-assets/wasm/pdfium.wasm`, "https://cdn.example.com/a.js"],
      origin,
      "/vellum/",
    );
    expect(leaked.ok).toBe(false);
    expect(leaked.violations).toHaveLength(2);
  });

  it("serves root and subpath with COOP/COEP/CORP headers on both 200 and 304 responses", async () => {
    const rootSite = makeTempDir("vellum-site-root-");
    const subSite = makeTempDir("vellum-site-sub-");
    writeDummyFile(path.join(rootSite, "index.html"), "<h1>root</h1>");
    writeDummyFile(path.join(subSite, "index.html"), "<h1>subpath</h1>");

    const server = await startSelfHostServer([
      { basePath: "/vellum/", dir: subSite },
      { basePath: "/", dir: rootSite },
    ]);
    try {
      const res200 = await fetch(`${server.origin}/vellum/`);
      expect(res200.status).toBe(200);
      expect(await res200.text()).toContain("subpath");
      expect(res200.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(res200.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
      expect(res200.headers.get("cross-origin-resource-policy")).toBe("same-origin");

      const etag = res200.headers.get("etag") ?? "";
      const res304 = await fetch(`${server.origin}/vellum/`, {
        headers: { "If-None-Match": etag },
      });
      expect(res304.status).toBe(304);
      expect(res304.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(res304.headers.get("cross-origin-embedder-policy")).toBe("require-corp");

      const rootRes = await fetch(`${server.origin}/`);
      expect(await rootRes.text()).toContain("root");
    } finally {
      await server.close();
    }
  });
});

describe("Phase 109-4: E2E preflight checks (#1381)", () => {
  it("reports missing items and exact recovery commands on a clean checkout", async () => {
    const cleanRoot = makeTempDir("vellum-clean-");
    const result = await runE2ePreflight({
      rootDir: cleanRoot,
      browsers: ["chromium", "webkit"],
      browserProbe: async () => ({ ok: false, path: "/missing" }),
    });
    expect(result.ok).toBe(false);
    expect(result.mode).toBe("missing");
    expect(result.recoveryCommands).toEqual(
      expect.arrayContaining([
        "pnpm install",
        "pnpm build:all",
        "pnpm build:wasm:docker",
        "pnpm exec playwright install chromium",
        "pnpm exec playwright install webkit",
      ]),
    );
    const report = formatPreflightReport(result);
    expect(report).toContain("NOT READY");
    expect(report).toContain("never auto-installs or publishes");
  });

  it("passes on ready checkout and toggles optional HWP enforcement", async () => {
    const readyRoot = makeTempDir("vellum-ready-");
    seedReadyCheckout(readyRoot, false);

    const optionalResult = await runE2ePreflight({
      rootDir: readyRoot,
      browsers: ["chromium"],
      browserProbe: async () => ({ ok: true, path: "/browser" }),
    });
    expect(optionalResult.ok).toBe(true);
    expect(optionalResult.mode).toBe("ready");
    expect(optionalResult.optionalMissing).toHaveLength(2);

    const strictResult = await runE2ePreflight({
      rootDir: readyRoot,
      browsers: ["chromium"],
      requireHwp: true,
      browserProbe: async () => ({ ok: true, path: "/browser" }),
    });
    expect(strictResult.ok).toBe(false);
    expect(strictResult.recoveryCommands).toEqual(["pnpm sync:rhwp"]);
  });

  it("parses CLI flags and exits non-zero on clean checkout", () => {
    expect(parsePreflightArgs(["--browser=webkit", "--require-hwp", "--json"])).toMatchObject({
      browsers: ["webkit"],
      requireHwp: true,
      json: true,
    });
    expect(parsePreflightArgs(["--project=firefox"])).toMatchObject({ browsers: ["firefox"] });

    const cleanRoot = makeTempDir("vellum-clean-cli-");
    const proc = spawnSync(
      process.execPath,
      [path.resolve("scripts/e2e-preflight.mjs"), `--root=${cleanRoot}`, "--json"],
      { encoding: "utf8" },
    );
    expect(proc.status).toBe(1);
    const payload = JSON.parse(proc.stdout);
    expect(payload.ok).toBe(false);
  });
});

describe("Phase 109-4: Playwright isolation & demo reopen configs (#1402, #1378)", () => {
  it("disables reuseExistingServer in all Playwright configs and keeps parallelism configurable", () => {
    for (const file of [
      "playwright.config.ts",
      "playwright-demo-logs.config.ts",
      "playwright-csp.config.ts",
    ]) {
      const content = readFileSync(path.resolve(file), "utf8");
      expect(content).not.toMatch(/reuseExistingServer\s*:\s*true/);
      expect(content).not.toMatch(/reuseExistingServer\s*:\s*!process\.env\.CI/);
      expect(content).toContain("reuseExistingServer: false");
    }
    const baseCfg = readFileSync(path.resolve("playwright.config.ts"), "utf8");
    expect(baseCfg).toContain("VELLUM_PW_WORKERS");
  });

  it("keeps COOP/COEP headers and subpath-safe assetsPath in both React and Vue demos", () => {
    for (const [viteCfg, entry] of [
      ["apps/demo-react/vite.config.ts", "apps/demo-react/src/main.tsx"],
      ["apps/demo-vue/vite.config.ts", "apps/demo-vue/src/main.ts"],
    ] as const) {
      const cfg = readFileSync(path.resolve(viteCfg), "utf8");
      expect(cfg).toContain("workerIsolation");
      expect(cfg).toContain("server:");
      expect(cfg).toContain("preview:");
      expect(cfg).toContain("coopCoepHeaders");

      const src = readFileSync(path.resolve(entry), "utf8");
      expect(src).toContain("BASE_URL");
      expect(src).not.toContain('assetsPath="/vellum-assets"');
      expect(src).not.toContain('assetsPath: "/vellum-assets"');
    }
  });
});
