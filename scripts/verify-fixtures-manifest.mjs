import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REQUIRED_FIELDS = ["file", "purpose", "source", "redistribution", "piiReview"];

export function validateFixturesManifest(actualFiles, manifest) {
  const errors = [];
  const entries = new Map();
  for (const item of manifest.fixtures ?? []) {
    for (const field of REQUIRED_FIELDS) {
      if (typeof item[field] !== "string" || item[field].trim().length === 0) {
        errors.push(`Fixture "${item.file ?? "unknown"}" missing required field "${field}".`);
      }
    }
    if (item.file) entries.set(item.file, item);
  }
  for (const file of actualFiles) {
    if (!entries.has(file)) {
      errors.push(`Fixture file "${file}" is not registered in MANIFEST.json.`);
    }
  }
  return errors;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = join(process.cwd(), "tests/fixtures");
  const manifestPath = join(dir, "MANIFEST.json");
  if (!existsSync(manifestPath)) {
    console.error("[verify-fixtures] Missing tests/fixtures/MANIFEST.json");
    process.exit(1);
  }
  const actualFiles = readdirSync(dir)
    .filter((f) => f !== "MANIFEST.json" && !f.startsWith("."))
    .sort();
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const errors = validateFixturesManifest(actualFiles, manifest);
  if (errors.length > 0) {
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`[verify-fixtures] PASSED (${actualFiles.length} fixtures registered).`);
}
