import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import { REAL_DOCUMENT_BROWSERS } from "../../scripts/check-real-document-report.mjs";
import { address } from "./targets.mjs";

const directory = process.env.VELLUM_REAL_DOCUMENT_RUN_DIR;
if (!directory) throw new Error("Use scripts/run-real-document-tests.mjs to run this suite.");

export default defineConfig({
  testDir: ".",
  testMatch: "real-document-*.spec.ts",
  outputDir: join(directory, "artifacts"),
  reporter: [["json", { outputFile: join(directory, "report.json") }]],
  retries: 0,
  workers: 2,
  timeout: 45_000,
  use: { baseURL: address("wc").url, trace: "off", screenshot: "off", video: "off" },
  projects: (REAL_DOCUMENT_BROWSERS as readonly ("chromium" | "firefox" | "webkit")[]).map(
    (browserName) => ({ name: `wc-${browserName}`, use: { browserName } }),
  ),
  webServer: {
    command: "node tests/hosts/serve.mjs wc preview",
    cwd: process.cwd(),
    url: address("wc").url,
    timeout: 120_000,
  },
});
