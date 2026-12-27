import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED_FIELDS = ["file", "purpose", "source", "redistribution", "piiReview"];

function registerManifestEntry(item, entries, errors) {
  for (const field of REQUIRED_FIELDS) {
    if (typeof item[field] !== "string" || item[field].trim().length === 0) {
      errors.push(`Fixture "${item.file ?? "unknown"}" missing required field "${field}".`);
    }
  }
  const name = typeof item.file === "string" ? item.file.trim() : "";
  if (!name) return;
  if (entries.has(name)) {
    errors.push(`Duplicate fixture manifest entry: "${name}".`);
  } else {
    entries.set(name, item);
  }
}

export function validateFixturesManifest(actualFiles, manifest) {
  const errors = [];
  const actualSet = new Set(actualFiles);
  const entries = new Map();

  for (const item of manifest?.fixtures ?? []) {
    registerManifestEntry(item, entries, errors);
  }

  for (const file of actualFiles) {
    if (!entries.has(file)) {
      errors.push(`Fixture file "${file}" is not registered in MANIFEST.json.`);
    }
  }
  for (const registeredFile of entries.keys()) {
    if (!actualSet.has(registeredFile)) {
      errors.push(
        `Registered fixture file "${registeredFile}" is missing from fixtures directory.`,
      );
    }
  }
  return errors;
}

function readArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1] !== undefined) return argv[idx + 1];
  return undefined;
}

function runCli(argv) {
  const dir = readArgValue(argv, "--dir") ?? join(process.cwd(), "tests/fixtures");
  const manifestPath = join(dir, "MANIFEST.json");
  if (!existsSync(dir)) {
    console.error("[verify-fixtures] Missing fixtures directory.");
    process.exit(1);
  }
  if (!existsSync(manifestPath)) {
    console.error("[verify-fixtures] Missing tests/fixtures/MANIFEST.json");
    process.exit(1);
  }
  const actualFiles = readdirSync(dir)
    .filter((f) => f !== "MANIFEST.json" && !f.startsWith("."))
    .sort();
  if (actualFiles.length === 0) {
    console.error("[verify-fixtures] No fixture files found to verify.");
    process.exit(1);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    console.error("[verify-fixtures] Invalid JSON in MANIFEST.json");
    process.exit(1);
  }
  const errors = validateFixturesManifest(actualFiles, manifest);
  if (errors.length > 0) {
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[verify-fixtures] PASSED (${actualFiles.length} fixtures registered).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}
