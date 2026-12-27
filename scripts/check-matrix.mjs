import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { targets } from "../tests/hosts/targets.mjs";

if (new Set(targets).size !== 8) throw Error("Expected eight hosts");
mkdirSync(".cache", { recursive: true });
const output = join(mkdtempSync(".cache/matrix-"), "results.json");
const run = spawnSync(
  "pnpm",
  [
    "exec",
    "playwright",
    "test",
    "-c",
    "tests/hosts/playwright.config.ts",
    "journey.spec.ts",
    "--reporter=list,json",
  ],
  { stdio: "inherit", env: { ...process.env, ["PLAYWRIGHT_JSON_OUTPUT_FILE"]: output } },
);
if (run.status !== 0) process.exit(1);
const report = JSON.parse(readFileSync(output, "utf8"));
const expected = new Set(
  targets.flatMap((name) => ["viewer", "workspace"].map((type) => `${name}/${type}`)),
);
for (const suite of report.suites) {
  const type = suite.file.split("-")[0];
  for (const spec of suite.specs)
    for (const test of spec.tests) {
      const key = `${test.projectName}/${type}`;
      if (
        !expected.delete(key) ||
        test.expectedStatus !== "passed" ||
        test.results.length !== 1 ||
        test.results[0].status !== "passed"
      )
        throw Error(`Unverified ${key}`);
    }
}
if (expected.size || report.errors.length)
  throw Error(`Missing or invalid matrix: ${[...expected]}`);
console.log("Verified 16 combinations", output);
