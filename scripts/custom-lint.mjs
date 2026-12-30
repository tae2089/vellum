#!/usr/bin/env node
// Project-specific mechanical checks that Biome and check-boundaries.mjs do not cover.
// Usage: node scripts/custom-lint.mjs [files...]   (no files: every tracked file)
import { readFileSync } from "node:fs";
import { checkFixtureFileNames } from "./fixture-filename-rule.mjs";
import { listGitPaths } from "./git-paths.mjs";
import { diagnoseOfficeXml } from "./office-xml-rule.mjs";
import { diagnoseUiCoordinates } from "./ui-coordinate-rule.mjs";

const diagnosticModes = new Map([
  ["--diagnose-office-xml", [diagnoseOfficeXml, "Office XML"]],
  ["--check-office-xml", [diagnoseOfficeXml, "Office XML", true]],
  ["--diagnose-ui-coordinates", [diagnoseUiCoordinates, "UI coordinate"]],
  ["--check-ui-coordinates", [diagnoseUiCoordinates, "UI coordinate", true]],
]);

const [option] = process.argv.slice(2);
const mode = diagnosticModes.get(option);
const args = process.argv.slice(mode ? 3 : 2);
let registry;
if (mode?.[0] === diagnoseOfficeXml && args[0] === "--reviewed-exceptions") {
  registry = args.splice(0, 2)[1];
  if (!registry) throw new Error("--reviewed-exceptions requires a JSON file");
}
const allFiles = args.length === 0;
const files = allFiles ? listGitPaths(["ls-files"]) : args;
if (mode) {
  const [diagnose, description, enforce] = mode;
  const diagnostics =
    diagnose === diagnoseOfficeXml
      ? diagnose(files, {
          reviewed: registry ? JSON.parse(readFileSync(registry, "utf8")) : [],
          registry,
          allFiles,
        })
      : diagnose(files);
  if (diagnostics.length) console.log(diagnostics.join("\n"));
  console.log(`[custom-lint] ${diagnostics.length} ${description} diagnostics`);
  if (enforce && diagnostics.length) process.exitCode = 1;
} else {
  const findings = checkFixtureFileNames(files, args.length === 0);
  if (findings.length) console.error(findings.join("\n"));
  console.log(`[custom-lint] 1 rule, ${findings.length} findings`);
  process.exitCode = findings.length ? 1 : 0;
}
