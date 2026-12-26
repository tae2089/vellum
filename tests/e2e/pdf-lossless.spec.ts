import path from "node:path";
import { expect, test } from "@playwright/test";
import type { LosslessReport } from "./pdf-lossless-worker";

const url = `/@fs/${path.resolve("tests/e2e/pdf-lossless-worker.ts").replaceAll(path.sep, "/")}`;

test("lossless optimization preserves every page and detects negative controls (#1147)", async ({
  page,
}) => {
  await page.goto("/");
  const report = await page.evaluate(async (url) => {
    const worker = new Worker(url, { type: "module" });
    try {
      return await new Promise<LosslessReport | null>((resolve) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = () => resolve(null);
        worker.postMessage(new URL("/vellum-assets/wasm", location.href).href);
      });
    } finally {
      worker.terminate();
    }
  }, url);
  if (!report) throw new Error("Comparison unavailable");

  // Explicitly select the only fields that may appear in the default output.
  for (const { page, changedPixels, totalPixels, status } of report.optimized.pages) {
    console.info({ page, changedPixels, totalPixels, status });
  }

  const expected = [
    [320, 240, 0],
    [320, 240, 0],
    [240, 360, 90],
    [300, 240, 270],
  ];
  const [originalSize, ...copies] = report.sizes;
  for (const size of copies) expect(size).toBeLessThan(originalSize);
  expect(report.removed).toBe(1);
  expect(report.deduplicated).toBe(3);

  for (const result of [report.optimized, report.asyncCopy]) {
    expect(result.counts).toEqual([4, 4]);
    expect(result.original).toEqual(expected);
    expect(result.copy).toEqual(expected);
    expect(result.matches).toBe(true);
    expect(result.pages).toHaveLength(4);
    for (const [index, row] of result.pages.entries()) {
      const [width, height] = expected[index];
      expect(row.page).toBe(index + 1);
      expect(row.status).toBe("match");
      expect(row.totalPixels).toBe(width * height);
      expect(row.changedPixels).toBe(0);
    }
  }

  // All four pages are present in the same geometry. Only the per-page
  // comparison can detect this ordering error.
  const swap = report.reordered;
  expect(swap.counts).toEqual([4, 4]);
  expect(swap.original).toEqual(swap.copy);
  expect(swap.pages.map((row) => row.status)).toEqual(["different", "different", "match", "match"]);
  for (const row of swap.pages.slice(0, 2)) expect(row.changedPixels).toBeGreaterThan(0);
  expect(report.missing.counts).toEqual([4, 3]);
  expect(report.missing.pages[3].status).toBe("missing");
  expect(report.geometry.pages.map((row) => row.status)).toEqual([
    "match",
    "match",
    "geometry",
    "geometry",
  ]);
  expect(report.failed.pages.map((row) => row.status)).toEqual([
    "match",
    "unrenderable",
    "match",
    "match",
  ]);
  for (const result of [swap, report.missing, report.geometry, report.failed]) {
    expect(result.matches).toBe(false);
  }
});
