#!/usr/bin/env node
// Project-specific mechanical rules that Biome and check-boundaries.mjs do not cover.
// Add a rule when a mistake from .omh/ai-mistakes.md can be caught by a pattern.
// Usage: node scripts/custom-lint.mjs [files...]   (no files: every tracked file)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

/** @type {{ name: string, files: RegExp, pattern: RegExp, message: string }[]} */
const rules = [];

const args = process.argv.slice(2);
const files = args.length
  ? args
  : execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
const findings = [];
for (const rule of rules) {
  for (const file of files.filter((name) => rule.files.test(name) && existsSync(name))) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (rule.pattern.test(line))
          findings.push(`${file}:${index + 1}: ${rule.name} ${rule.message}`);
      });
  }
}
if (findings.length) console.error(findings.join("\n"));
console.log(`[custom-lint] ${rules.length} rules, ${findings.length} findings`);
process.exitCode = findings.length ? 1 : 0;
