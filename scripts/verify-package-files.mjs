import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { wrappers } from "./sdk-packages.mjs";

const ROOT = process.cwd();

export const REQUIRED_WASM_ASSETS = Object.freeze([
  "assets/wasm/pdfium.mjs",
  "assets/wasm/pdfium.wasm",
  "assets/wasm/vellum_core.mjs",
  "assets/wasm/vellum_core.wasm",
  "assets/wasm/rhwp.js",
  "assets/wasm/rhwp_bg.wasm",
]);

export const PACKAGES = Object.freeze([
  {
    name: "core",
    dir: "packages/core",
    required: ["dist/index.js", "dist/index.d.ts", ...REQUIRED_WASM_ASSETS],
  },
  { name: "ui", dir: "packages/ui", required: ["dist/index.js", "dist/index.d.ts"] },
  ...wrappers.map((name) => ({
    name,
    dir: `packages/${name}`,
    required: ["dist/index.js", "dist/index.d.ts", "dist/workspace.js", "dist/workspace.d.ts"],
  })),
]);

const FORBIDDEN_PREFIXES = ["tests/", "src/", ".cache/", "node_modules/", "_workspace/", ".git/"];
const FORBIDDEN_SUFFIXES = [".env", ".pem", ".key", ".log", ".tgz"];

function isForbiddenExtraFile(filePath) {
  if (FORBIDDEN_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
    return true;
  }
  const base = basename(filePath);
  if (base.startsWith(".env")) return true;
  return FORBIDDEN_SUFFIXES.some((suffix) => filePath.endsWith(suffix));
}

export function validatePackedFileList(pkgName, files, required) {
  const errors = [];
  if (!Array.isArray(files) || files.length === 0) {
    return [`[${pkgName}] missing build artifacts: packed file list is empty`];
  }
  const fileSet = new Set(files);
  for (const req of required) {
    if (!fileSet.has(req)) {
      errors.push(`[${pkgName}] missing required file: ${req}`);
    }
  }
  for (const file of files) {
    if (isForbiddenExtraFile(file)) {
      errors.push(`[${pkgName}] out-of-scope file included: ${file}`);
    }
  }
  return errors;
}

export function verifyPackagesInDir(rootDir = ROOT, packages = PACKAGES) {
  const allErrors = [];
  const results = [];

  for (const pkg of packages) {
    const absDir = join(rootDir, pkg.dir);
    const pkgJsonPath = join(absDir, "package.json");
    if (!existsSync(pkgJsonPath)) {
      const err = `[${pkg.name}] missing package.json at ${pkg.dir}/package.json`;
      allErrors.push(err);
      results.push({ name: pkg.name, fileCount: 0, errors: [err] });
      continue;
    }

    const pkgMeta = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    const displayName = pkgMeta.name ?? pkg.name;
    let files = [];
    try {
      const raw = execFileSync("npm", ["pack", "--dry-run", "--json"], {
        cwd: absDir,
        encoding: "utf8",
      });
      const parsed = JSON.parse(raw);
      files = (parsed[0]?.files ?? []).map((f) => f.path);
    } catch {
      const err = `[${displayName}] failed to inspect package files via npm pack --dry-run`;
      allErrors.push(err);
      results.push({ name: displayName, fileCount: 0, errors: [err] });
      continue;
    }

    const errs = validatePackedFileList(displayName, files, pkg.required);
    allErrors.push(...errs);
    results.push({ name: displayName, fileCount: files.length, errors: errs });
  }

  return { passed: allErrors.length === 0, errors: allErrors, results };
}

function runCli() {
  const report = verifyPackagesInDir(ROOT);
  for (const res of report.results) {
    console.log(`[verify-pkg] ${res.name}: ${res.fileCount} files (${res.errors.length} errors)`);
  }
  if (!report.passed) {
    for (const err of report.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log("[verify-pkg] PASSED");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
