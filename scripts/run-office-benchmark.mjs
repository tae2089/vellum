import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { formatOfficeBenchmarkTable, mockCanvasMode } from "./office-bench-mode.mjs";

async function runBrowserBenchmark() {
  const { chromium } = await import("@playwright/test");
  const { coopCoepHeaders } = await import("../apps/demo-isolation.ts");
  const { startBenchmarkServer } = await import("./perf-bench-server.mjs");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await startBenchmarkServer({
    root,
    configFile: false,
    publicDir: "packages/core/assets",
    optimizeDeps: { entries: ["scripts/office-benchmark.mjs"] },
    server: { headers: coopCoepHeaders },
  });
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.route(`${server.url}/`, (route) =>
      route.fulfill({
        contentType: "text/html",
        headers: coopCoepHeaders,
        body: "<!doctype html>",
      }),
    );
    await page.goto(server.url);
    const report = await page.evaluate(async () => {
      const { benchmarkBrowserOffice } = await import("/scripts/office-benchmark.mjs");
      return benchmarkBrowserOffice();
    });
    return { runtimeVersion: browser.version(), ...report };
  } finally {
    try {
      await browser?.close();
    } finally {
      await server.close();
    }
  }
}

async function runMockBenchmark() {
  const { benchmarkOffice } = await import("./office-benchmark.mjs");
  const report = await benchmarkOffice(mockCanvasMode);
  return { runtimeVersion: process.version, ...report };
}

const { values } = parseArgs({ options: { browser: { type: "boolean" } } });
const report = values.browser ? await runBrowserBenchmark() : await runMockBenchmark();
console.log(JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2));
console.log(formatOfficeBenchmarkTable(report));
