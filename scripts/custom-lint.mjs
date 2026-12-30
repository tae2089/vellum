#!/usr/bin/env node
// Project-specific mechanical checks that Biome and check-boundaries.mjs do not cover.
// Usage: node scripts/custom-lint.mjs [files...]   (no files: every tracked file)
import { checkFixtureFileNames } from "./fixture-filename-rule.mjs";
import { listGitPaths } from "./git-paths.mjs";

const args = process.argv.slice(2);
const files = args.length ? args : listGitPaths(["ls-files"]);
const findings = checkFixtureFileNames(files, args.length === 0);
if (findings.length) console.error(findings.join("\n"));
console.log(`[custom-lint] 1 rule, ${findings.length} findings`);
process.exitCode = findings.length ? 1 : 0;
