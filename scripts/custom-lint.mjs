#!/usr/bin/env node
// Project-specific mechanical checks that Biome and check-boundaries.mjs do not cover.
// Usage: node scripts/custom-lint.mjs [files...]   (no files: every tracked file)
import { readFileSync } from "node:fs";
import { checkFixtureFileNames } from "./fixture-filename-rule.mjs";
import { listGitPaths } from "./git-paths.mjs";
import { diagnoseOfficeXml } from "./office-xml-rule.mjs";

const [option] = process.argv.slice(2);
const diagnose = option === "--diagnose-office-xml";
const args = process.argv.slice(diagnose ? 3 : 2);
let registry;
if (diagnose && args[0] === "--reviewed-exceptions") {
  registry = args.splice(0, 2)[1];
  if (!registry) throw new Error("--reviewed-exceptions requires a JSON file");
}
const files = args.length ? args : listGitPaths(["ls-files"]);
if (diagnose) {
  const diagnostics = diagnoseOfficeXml(files, {
    reviewed: registry ? JSON.parse(readFileSync(registry, "utf8")) : [],
    registry,
    allFiles: args.length === 0,
  });
  if (diagnostics.length) console.log(diagnostics.join("\n"));
  console.log(`[custom-lint] ${diagnostics.length} Office XML diagnostics`);
} else {
  const findings = checkFixtureFileNames(files, args.length === 0);
  if (findings.length) console.error(findings.join("\n"));
  console.log(`[custom-lint] 1 rule, ${findings.length} findings`);
  process.exitCode = findings.length ? 1 : 0;
}
