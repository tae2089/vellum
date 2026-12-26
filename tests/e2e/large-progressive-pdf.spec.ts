import path from "node:path";
import { expect, type JSHandle, test } from "@playwright/test";
import type { PdfWorkerClient } from "../../packages/core/src/index.js";
import { routeLargeProgressivePdf } from "./large-progressive-fixture";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

async function readText(client: JSHandle<PdfWorkerClient>, pageIndex: number) {
  const text = await client.evaluate((c, i) => c.getPageText(i), pageIndex);
  expect(text.fullText).toContain("Final approval");
  expect(text.fullText).toContain("Review complete");
}

async function render(client: JSHandle<PdfWorkerClient>, pageIndex: number) {
  // Only the last page has a green approval panel.
  const [r, g, b, alpha] = await client.evaluate(async (c, i) => {
    const rgba = await c.render(i, 600, 500, 0);
    const offset = (380 * 600 + 100) * 4;
    return Array.from(rgba.subarray(offset, offset + 4));
  }, pageIndex);
  expect(r).toBeLessThan(20);
  expect(g).toBeGreaterThan(110);
  expect(b).toBeLessThan(110);
  expect(alpha).toBe(255);
}

for (const scenario of ["direct text", "failed replacement", "failed full download"]) {
  test(`a PDF larger than the default cache renders its last page after ${scenario} (#1151)`, async ({
    page,
  }) => {
    await page.goto("/");
    const linearized = scenario !== "failed replacement";
    const source = await routeLargeProgressivePdf(page, linearized);
    const client = await page.evaluateHandle(async (url) => {
      const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
        url
      );
      const client = new PdfWorkerClient();
      await client.init(new URL("/vellum-assets/wasm", location.href).href);
      return client;
    }, `/@fs/${core}`);
    try {
      const { document, stats } = await client.evaluate(
        (c, url) => c.openProgressive({ url, fileName: "large-progressive.pdf" }),
        source.url,
      );
      expect(document.pageCount).toBe(3);
      expect(stats).toMatchObject({
        active: true,
        rangeSupported: true,
        fallbackToFullGet: false,
        totalBytes: source.totalBytes,
      });
      if (linearized) expect(stats.linearized).toBe(true);
      expect(stats.totalBytes).toBeGreaterThan(8 * 1024 * 1024);
      expect(stats.loadedBytes).toBeLessThan(stats.totalBytes);
      expect(source.fullGets).toBe(0);
      expect(source.ranges).toContain(0);

      if (scenario === "failed replacement") {
        const code = await client.evaluate(async (c) => {
          const bytes = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
          return c.open(bytes, "incomplete.pdf").then(
            () => null,
            (error) => error.code,
          );
        });
        expect(code).toBe("DOCUMENT_OPEN_FAILED");
        expect(await client.evaluate((c) => c.getProgressiveStats())).toEqual(stats);
      }

      const last = document.pageCount - 1;
      if (scenario === "failed full download") {
        // Fail partway through materialization, after the header and trailer are available.
        source.failAt = 4 * 1024 * 1024;
        const failure = await client.evaluate(
          (c, i) =>
            c.getPageText(i).then(
              () => null,
              (err) => err.code,
            ),
          last,
        );
        expect(failure).toBe("FETCH_FAILED");
        const cached = await client.evaluate((c) => c.getPageText(0));
        expect(cached.fullText).toContain("Project overview");
        expect(source.failedRanges).toBe(1);
        source.failAt = -1;
      }
      const [first, second] =
        scenario === "failed replacement" ? [render, readText] : [readText, render];
      await first(client, last);
      expect(await client.evaluate((c) => c.getProgressiveStats())).toBeNull();
      const requests = source.ranges.length + source.fullGets;
      // A small overlap with the initial header and trailer is enough. Never read twice.
      expect(requests).toBeLessThanOrEqual(Math.ceil(stats.totalBytes / (256 * 1024)) + 2);
      expect(source.fullGets).toBe(0);
      await second(client, last);
      const firstPage = await client.evaluate((c) => c.getPageText(0));
      expect(firstPage.fullText).toContain("Project overview");
      expect(source.ranges.length + source.fullGets).toBe(requests);
    } finally {
      await client.evaluate((c) => c.dispose());
      await client.dispose();
    }
  });
}
