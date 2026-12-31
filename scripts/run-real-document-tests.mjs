import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isRealDocumentInventory,
  REAL_DOCUMENT_BROWSERS,
  validateRealDocumentReport,
} from "./check-real-document-report.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function failure(reason) {
  return [{ documentId: null, browser: null, reason }];
}

function inventory() {
  const result = spawnSync(process.execPath, ["scripts/read-real-document-inventory.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) throw new Error("Inventory could not be loaded");
  return JSON.parse(result.stdout);
}

function runPlaywright(directory, browser, documents) {
  const env = { ...process.env };
  env.VELLUM_REAL_DOCUMENT_RUN_DIR = directory;
  // The runner owns the output path. Inherited reporter overrides cannot redirect it.
  delete env.PLAYWRIGHT_JSON_OUTPUT_DIR;
  delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  delete env.PLAYWRIGHT_HTML_OUTPUT_DIR;

  const args = [
    "exec",
    "playwright",
    "test",
    "-c",
    "tests/hosts/playwright.real-documents.config.mts",
  ];
  if (browser) args.push("--project", `wc-${browser}`);
  const { status } = spawnSync("pnpm", args, { cwd: ROOT, env, stdio: "ignore" });
  try {
    const report = JSON.parse(readFileSync(join(directory, "report.json"), "utf8"));
    const findings = validateRealDocumentReport(report, documents, browser ? [browser] : undefined);
    return status === 0 || findings.length > 0 ? findings : failure("playwright-failed");
  } catch {
    return failure("report-unavailable");
  }
}

function run(args) {
  const [option] = args;
  if (args.length > 1 || (option !== undefined && !option.startsWith("--browser="))) {
    return failure("invalid-arguments");
  }
  const browser = option?.slice("--browser=".length);
  if (browser !== undefined && !REAL_DOCUMENT_BROWSERS.includes(browser)) {
    return failure("invalid-browser-scope");
  }
  let documents;
  try {
    documents = inventory();
  } catch {
    return failure("inventory-unavailable");
  }
  if (!isRealDocumentInventory(documents)) return failure("invalid-inventory");

  const directory = mkdtempSync(join(tmpdir(), "vellum-real-documents-"));
  try {
    return runPlaywright(directory, browser, documents);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let findings;
try {
  findings = run(process.argv.slice(2));
} catch {
  findings = failure("local-run-failed");
}
console.log(JSON.stringify(findings));
process.exitCode = findings.length === 0 ? 0 : 1;
