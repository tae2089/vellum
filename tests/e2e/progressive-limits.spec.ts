import { expect, test } from "@playwright/test";
import { coreApi, probeProgressiveLimit, routeLimitedPdf } from "./progressive-limits-fixture";
import { buildVersionPdf } from "./range-version-fixture";
import { replaceDocument } from "./replace-document";

const pdf = buildVersionPdf("B");
const defaultLimit = 100 * 1024 * 1024;
const head = { method: "HEAD", range: null, status: 200 };

for (const scenario of ["default", "no-size", "understated", "oversized-range"] as const) {
  test(`progressive loading stops at the byte limit (${scenario}, #1322)`, async ({ page }) => {
    await page.goto("/");
    const source = await routeLimitedPdf(page, scenario, pdf);
    const result = await probeProgressiveLimit(page, source);
    expect(result).toMatchObject({
      code: "FETCH_FAILED",
      firstChunkReady: false,
      cachedBytes: 0,
      hasFullDocument: false,
    });
    if (scenario === "default") {
      expect(source.requests).toEqual([head]);
      expect(result.pulls).toBe(0);
      expect(result.details).toMatchObject({
        maxDocumentBytes: defaultLimit,
        sizeBytes: defaultLimit + 1,
      });
    } else {
      const isRange = scenario === "oversized-range";
      expect(source.requests).toEqual([
        head,
        {
          method: "GET",
          range: scenario === "no-size" ? null : "bytes=0-1023",
          status: isRange ? 206 : 200,
        },
      ]);
      const limit = isRange ? source.chunkSize : pdf.length;
      expect(result.cancelled).toBe(true);
      expect(result.receivedBytes).toBeGreaterThan(limit);
      expect(result.receivedBytes).toBeLessThanOrEqual(limit + 512);
      expect(result.details?.sizeBytes).toBe(result.receivedBytes);
      if (isRange) {
        expect(result.details?.maxRangeBytes).toBe(source.chunkSize);
        expect(result.details?.maxDocumentBytes).toBeUndefined();
      } else {
        expect(result.details?.maxDocumentBytes).toBe(pdf.length);
      }
    }

    source.recover();
    const { url, chunkSize, maxDocumentBytes } = source;
    const text = await page.evaluate(
      async ({ api, url, chunkSize, maxDocumentBytes }) => {
        const { ProgressivePdfLoader }: typeof import("../../packages/core/src/index.js") =
          await import(api);
        const loader = new ProgressivePdfLoader({ url, chunkSize, maxDocumentBytes });
        try {
          return new TextDecoder().decode(await loader.materializeAll(1));
        } finally {
          loader.clear();
        }
      },
      { api: coreApi, url, chunkSize, maxDocumentBytes },
    );
    expect(text).toBe(pdf.toString("ascii"));
  });
}

for (const scenario of ["default", "oversized-range"] as const) {
  test(`PDF Worker reports the ${scenario} limit and opens the corrected PDF (#1322)`, async ({
    page,
  }) => {
    await page.goto("/");
    const source = await routeLimitedPdf(page, scenario, pdf);
    const client = await page.evaluateHandle(async (api) => {
      const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
        api
      );
      const worker = new PdfWorkerClient();
      await worker.init(new URL("/vellum-assets/wasm", location.href).href);
      return worker;
    }, coreApi);
    // PDFium progressive sessions use a minimum range of 4 KiB.
    const params = {
      url: source.url,
      fileName: "limit.pdf",
      chunkSize: 4096,
      maxDocumentBytes: source.maxDocumentBytes,
    };
    try {
      const failure = await client.evaluate(
        (worker, params) =>
          worker.openProgressive(params).then(
            () => null,
            ({ code, details }) => ({ code, details }),
          ),
        params,
      );
      expect(failure?.code).toBe("FETCH_FAILED");
      if (scenario === "default") {
        expect(source.requests).toEqual([head]);
        expect(failure?.details).toMatchObject({
          maxDocumentBytes: defaultLimit,
          sizeBytes: defaultLimit + 1,
        });
      } else {
        expect(source.requests).toEqual([
          head,
          { method: "GET", range: "bytes=0-4095", status: 206 },
        ]);
        expect(failure?.details?.maxRangeBytes).toBe(params.chunkSize);
        expect(failure?.details?.sizeBytes).toBeGreaterThan(params.chunkSize);
        expect(failure?.details?.maxDocumentBytes).toBeUndefined();
      }

      source.recover();
      const opened = await client.evaluate(
        (worker, params) => worker.openProgressive(params),
        params,
      );
      expect(opened.document.pageCount).toBe(2);
      for (const index of [0, 1]) {
        const text = await client.evaluate((worker, i) => worker.getPageText(i), index);
        expect(text.fullText).toContain("Edition B");
      }
    } finally {
      await client.evaluate((worker) => worker.dispose());
      await client.dispose();
    }
  });
}

test("PDF merge honors the host's current byte limit without changing the open document (#1322)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "original.pdf",
    mimeType: "application/pdf",
    buffer: buildVersionPdf("A"),
  });
  const first = viewer.locator('.page-slot[data-page="0"] .text-layer');
  const total = viewer.locator(".page-input + span");
  await expect(first).toContainText("Edition A");
  await expect(total).toHaveText("/ 2");
  const rejection = await viewer.evaluate(async (el, bytes) => {
    const host = el as HTMLElement & {
      maxDocumentBytes: number;
      mergeDocument(file: File): Promise<void>;
    };
    host.maxDocumentBytes = bytes.length;
    const events: string[] = [];
    host.addEventListener("viewer-error", (event) =>
      events.push((event as CustomEvent).detail.code),
    );
    // A single trailing whitespace byte keeps the PDF valid and puts it just over the cap.
    const file = new File([new Uint8Array(bytes), "\n"], "extra.pdf", { type: "application/pdf" });
    let reads = 0;
    const read = file.arrayBuffer.bind(file);
    file.arrayBuffer = () => {
      reads++;
      return read();
    };
    return host.mergeDocument(file).then(
      () => null,
      ({ code, details }) => ({ code, details, events, reads }),
    );
  }, Array.from(pdf));
  expect(rejection).toMatchObject({
    code: "FETCH_FAILED",
    details: { sizeBytes: pdf.length + 1, maxDocumentBytes: pdf.length },
    events: ["FETCH_FAILED"],
    reads: 0,
  });
  await expect(total).toHaveText("/ 2");
  await expect(first).toContainText("Edition A");

  await viewer.locator("#merge-picker").setInputFiles({
    name: "accepted.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await expect(total).toHaveText("/ 4");
  const input = viewer.locator(".page-input");
  await input.fill("4");
  await input.press("Enter");
  await expect(viewer.locator('.page-slot[data-page="3"] .text-layer')).toContainText("Edition B");
});
