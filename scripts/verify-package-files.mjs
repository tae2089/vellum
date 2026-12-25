import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const PACKAGES = [
  { name: "core", dir: "packages/core", required: ["dist/index.js", "dist/index.d.ts"] },
  { name: "ui", dir: "packages/ui", required: ["dist/index.js", "dist/index.d.ts"] },
  { name: "react", dir: "packages/react", required: ["dist/index.js", "dist/index.d.ts"] },
  { name: "vue", dir: "packages/vue", required: ["dist/index.js", "dist/index.d.ts"] },
];

const FORBIDDEN_PREFIXES = ["tests/", "src/", ".cache/", "node_modules/"];

export function validatePackedFileList(pkgName, files, required) {
  const errors = [];
  const fileSet = new Set(files);
  for (const req of required) {
    if (!fileSet.has(req)) errors.push(`[${pkgName}] missing required file: ${req}`);
  }
  for (const f of files) {
    if (FORBIDDEN_PREFIXES.some((p) => f.startsWith(p))) {
      errors.push(`[${pkgName}] out-of-scope file included: ${f}`);
    }
  }
  return errors;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const allErrors = [];
  for (const pkg of PACKAGES) {
    const absDir = join(ROOT, pkg.dir);
    if (!existsSync(join(absDir, "package.json"))) continue;
    const raw = execFileSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: absDir,
      encoding: "utf8",
    });
    const parsed = JSON.parse(raw);
    const files = (parsed[0]?.files ?? []).map((f) => f.path);
    const pkgMeta = JSON.parse(readFileSync(join(absDir, "package.json"), "utf8"));
    const errs = validatePackedFileList(pkgMeta.name ?? pkg.name, files, pkg.required);
    allErrors.push(...errs);
    console.log(`[verify-pkg] ${pkgMeta.name}: ${files.length} files (${errs.length} errors)`);
  }
  if (allErrors.length > 0) {
    for (const e of allErrors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log("[verify-pkg] PASSED");
}
