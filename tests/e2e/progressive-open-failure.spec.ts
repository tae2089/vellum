import path from "node:path";
import { expect, type JSHandle, test } from "@playwright/test";
import type { PdfWorkerClient } from "../../packages/core/src/index.js";
import {
  buildProgressiveFormPdf,
  pageTitles,
  routeProgressiveFormPdf,
} from "./progressive-form-fixture";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

async function renderLastPage(client: JSHandle<PdfWorkerClient>) {
  const result = await client.evaluate(async (client) => {
    const pixels = await client.render(2, 600, 800, 0);
    // At the fixture's native page size the title baseline is 180 px below the top.
    const columns = new Array<number>(480).fill(0);
    for (let y = 145; y < 195; y++) {
      for (let x = 60; x < 540; x++) {
        const offset = 4 * (y * 600 + x);
        if (pixels[offset] < 100 && pixels[offset + 3] > 200) columns[x - 60]++;
      }
    }
    return { size: pixels.length, columns };
  });
  expect(result.size).toBe(600 * 800 * 4);
  const ink = result.columns.reduce((sum, count) => sum + count, 0);
  expect(ink).toBeGreaterThan(100);
  expect(ink).toBeLessThan(480 * 50 * 0.5);
  return result.columns;
}

test("unread pages still load after a failed progressive replacement, until a new PDF opens (#1151)", async ({
  page,
}) => {
  await page.goto("/");
  const { url, chunkSize, ranges } = await routeProgressiveFormPdf(page);
  const missing = new URL("/missing-form.pdf", page.url()).href;
  let missingRequests = 0;
  await page.route(missing, (route) => {
    missingRequests++;
    return route.fulfill({ status: 404 });
  });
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
      (client, params) => client.openProgressive(params),
      { url, chunkSize, fileName: "progressive-form.pdf" },
    );
    expect(document.pageCount).toBe(pageTitles.length);
    expect(stats).toMatchObject({ active: true, rangeSupported: true, fallbackToFullGet: false });
    expect(stats.loadedBytes).toBeLessThan(stats.totalBytes);
    const failure = await client.evaluate(
      (client, params) =>
        client.openProgressive(params).then(
          () => null,
          (error) => ({ name: error.name, code: error.code }),
        ),
      { url: missing, chunkSize, fileName: "missing-form.pdf" },
    );
    expect(missingRequests).toBeGreaterThan(0);
    expect(failure).toEqual({ name: "VellumError", code: "FETCH_FAILED" });
    expect(await client.evaluate((client) => client.getProgressiveStats())).toEqual(stats);
    expect(ranges).not.toContain(2 * chunkSize);
    expect(ranges).not.toContain(4 * chunkSize);

    const second = await client.evaluate((client) => client.getPageText(1));
    expect(second.fullText).toContain(pageTitles[1]);
    expect(ranges).toContain(2 * chunkSize);
    expect(ranges).not.toContain(4 * chunkSize);
    const original = await renderLastPage(client);
    expect(ranges).toContain(4 * chunkSize);
    const last = await client.evaluate((client) => client.getPageText(2));
    expect(last.fullText).toContain(pageTitles[2]);

    // Keep the stream length and xref offsets intact while changing the page being checked.
    const title = "Revised submission";
    expect(title.length).toBe(pageTitles[2].length);
    const replacement = buildProgressiveFormPdf().toString("ascii").replace(pageTitles[2], title);
    await client.evaluate(
      (client, pdf) => client.open(new TextEncoder().encode(pdf), "replacement.pdf"),
      replacement,
    );
    expect(await client.evaluate((client) => client.getProgressiveStats())).toBeNull();
    const updated = await client.evaluate((client) => client.getPageText(2));
    expect(updated.fullText).toContain(title);
    expect(updated.fullText).not.toContain(pageTitles[2]);
    expect(await renderLastPage(client)).not.toEqual(original);
  } finally {
    await client.evaluate((client) => client.dispose());
    await client.dispose();
  }
});
