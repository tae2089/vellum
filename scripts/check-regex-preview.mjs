// Run after pnpm build:all with the demo WASM assets installed. Dev mode has a
// separate header middleware path and cannot verify WebKit's cached worker load.
import path from "node:path";
import { chromium, expect, firefox, webkit } from "@playwright/test";
import { preview } from "vite";

async function checkDocument(browser, url, file) {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    const viewer = page.locator("vellum-viewer");
    await viewer.locator("#file-picker").setInputFiles(path.resolve("tests/fixtures", file));
    await expect(viewer.locator(".text-layer").first()).toContainText("Vellum", {
      timeout: 15_000,
    });
    const results = await viewer.evaluate(async (host) => {
      const engine = host.getEngine();
      const counts = [];
      for (const pattern of ["[V]ellum", "V".repeat(257), "[V]ellum"]) {
        try {
          counts.push((await engine.search(pattern, { regex: true })).matches.length);
        } catch (error) {
          counts.push(error.code);
        }
      }
      return counts;
    });
    expect(results[0]).toBeGreaterThan(0);
    expect(results[1]).toBe("REGEX_LIMIT_EXCEEDED");
    expect(results[2]).toBe(results[0]);
  } finally {
    await page.close();
  }
}

for (const framework of ["react", "vue"]) {
  const app = await preview({
    root: `apps/demo-${framework}`,
    preview: { host: "localhost", port: 5196 },
    logLevel: "error",
  });
  try {
    const url = app.resolvedUrls.local[0];
    for (const type of [chromium, webkit, firefox]) {
      const browser = await type.launch();
      try {
        for (const file of ["korean-sample.pdf", "rich-korean-sample.docx"]) {
          await checkDocument(browser, url, file);
          console.log(`Passed ${framework} / ${type.name()} / ${file}`);
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    await app.close();
  }
}
