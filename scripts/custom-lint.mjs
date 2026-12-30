#!/usr/bin/env node
// Project-specific mechanical checks that Biome and check-boundaries.mjs do not cover.
// Usage: node scripts/custom-lint.mjs [files...]   (no files: every tracked file)
import { checkFixtureFileNames } from "./fixture-filename-rule.mjs";
import { listGitPaths } from "./git-paths.mjs";
import { diagnoseUiCoordinates } from "./ui-coordinate-rule.mjs";

const diagnosticModes = new Map([
  ["--diagnose-ui-coordinates", [diagnoseUiCoordinates, "UI coordinate"]],
  ["--check-ui-coordinates", [diagnoseUiCoordinates, "UI coordinate", true]],
]);

const [option] = process.argv.slice(2);
const mode = diagnosticModes.get(option);
const args = process.argv.slice(mode ? 3 : 2);
const files = args.length ? args : listGitPaths(["ls-files"]);
if (mode) {
  const [diagnose, description, enforce] = mode;
  const diagnostics = diagnose(files);
  if (diagnostics.length) console.log(diagnostics.join("\n"));
  console.log(`[custom-lint] ${diagnostics.length} ${description} diagnostics`);
  if (enforce && diagnostics.length) process.exitCode = 1;
} else {
  const findings = checkFixtureFileNames(files, args.length === 0);
  if (findings.length) console.error(findings.join("\n"));
  console.log(`[custom-lint] 1 rule, ${findings.length} findings`);
  process.exitCode = findings.length ? 1 : 0;
}
