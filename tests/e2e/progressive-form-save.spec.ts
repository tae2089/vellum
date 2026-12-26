import path from "node:path";
import { expect, type JSHandle, type Page, test } from "@playwright/test";
import type { PdfWorkerClient } from "../../packages/core/src/index.js";
import {
  buildProgressiveFormPdf,
  formDraft,
  pageTitles,
  routeProgressiveFormPdf,
} from "./progressive-form-fixture";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

async function createClient(page: Page) {
  return page.evaluateHandle(async (url) => {
    const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
      url
    );
    const client = new PdfWorkerClient();
    await client.init(new URL("/vellum-assets/wasm", location.href).href);
    return client;
  }, `/@fs/${core}`);
}

async function expectSavedCopy(client: JSHandle<PdfWorkerClient>) {
  const copy = await client.evaluate(async (client) => {
    const saved = await client.saveDocument();
    await client.close();
    const { pageCount } = await client.open(saved, "saved.pdf");
    const texts: string[] = [];
    const fields = [];
    for (let i = 0; i < pageCount; i++) {
      texts.push((await client.getPageText(i)).fullText);
      fields.push(...(await client.getFormFields(i)));
    }
    return { texts, fields };
  });
  expect(copy.texts.map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
    "VELLUM / PROJECT RECORD / 01 Opening summary Review all three pages.",
    "VELLUM / PROJECT RECORD / 02 Contact information Project owner",
    "VELLUM / PROJECT RECORD / 03 Submission receipt Keep this copy for your records.",
  ]);
  expect(copy.fields).toEqual([
    expect.objectContaining({
      pageIndex: formDraft.pageIndex,
      type: formDraft.type,
      name: formDraft.name,
      value: formDraft.defaultValue,
    }),
  ]);
}

async function expectFailedEdit(
  client: JSHandle<PdfWorkerClient>,
  source: Awaited<ReturnType<typeof routeProgressiveFormPdf>>,
) {
  source.failNextRange();
  const failure = await client.evaluate(async (client, draft) => {
    try {
      await client.createFormField({ ...draft, name: "DiscardedOwner" });
      return null;
    } catch (error) {
      return (error as { code: string }).code;
    }
  }, formDraft);
  expect(failure).toBe("FETCH_FAILED");
  expect(await client.evaluate((client) => client.getProgressiveStats())).toMatchObject({
    active: true,
    fallbackToFullGet: false,
  });
  // Reading the page is allowed here, but getFormFields itself would load the whole file.
  const first = await client.evaluate((client) => client.getPageText(0));
  expect(first.fullText).toContain(pageTitles[0]);
}

for (const retry of [false, true]) {
  const scenario = retry ? "after a failed range and retry" : "on the first attempt";
  test(`progressive PDF preserves all pages and one new form field ${scenario} (#1591)`, async ({
    page,
  }) => {
    await page.goto("/");
    const source = await routeProgressiveFormPdf(page);
    const client = await createClient(page);
    try {
      const { url, chunkSize, ranges } = source;
      const { document, stats } = await client.evaluate(
        (client, params) => client.openProgressive(params),
        { url, chunkSize, fileName: "progressive-form.pdf" },
      );
      expect(document.pageCount).toBe(pageTitles.length);
      expect(stats).toMatchObject({ active: true, rangeSupported: true, fallbackToFullGet: false });
      expect(stats.loadedBytes).toBeLessThan(stats.totalBytes);
      expect(ranges).not.toContain(2 * chunkSize);
      expect(ranges).not.toContain(4 * chunkSize);

      if (retry) await expectFailedEdit(client, source);
      const index = await client.evaluate(
        (client, draft) => client.createFormField(draft),
        formDraft,
      );
      expect(index).toBeGreaterThanOrEqual(0);
      // Assert before save or getFormFields, either of which could mask a missing full download.
      expect(await client.evaluate((client) => client.getProgressiveStats())).toBeNull();
      const offsets = Array.from(
        { length: Math.ceil(stats.totalBytes / chunkSize) },
        (_, i) => i * chunkSize,
      );
      expect(new Set(ranges)).toEqual(new Set(offsets));
      expect(ranges).toHaveLength(offsets.length + Number(retry));
      await expectSavedCopy(client);
    } finally {
      await client.evaluate((client) => client.dispose());
      await client.dispose();
    }
  });
}

for (const action of ["materialize", "replace", "close"] as const) {
  test(`a delayed page request resolves against the correct document on ${action} (#1590)`, async ({
    page,
  }) => {
    await page.goto("/");
    const { url, chunkSize } = await routeProgressiveFormPdf(page);
    const client = await createClient(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const params = { url, chunkSize, fileName: "progressive-form.pdf" };
      await client.evaluate((client, params) => client.openProgressive(params), params);
      let waiting = 0;
      await page.route(url, async (route) => {
        waiting++;
        await held;
        await route.fallback();
      });
      const reading = client.evaluate((client) =>
        client.getPageText(1).then(
          (result) => result.fullText,
          (error) => error.code,
        ),
      );
      await expect.poll(() => waiting).toBeGreaterThan(0);
      if (action === "materialize") {
        const previous = waiting;
        const editing = client.evaluate(
          (client, draft) => client.createFormField(draft),
          formDraft,
        );
        await expect.poll(() => waiting).toBeGreaterThan(previous);
        release();
        const [text, field] = await Promise.all([reading, editing]);
        expect(text).toContain(pageTitles[1]);
        expect(field).toBeGreaterThanOrEqual(0);
        await expectSavedCopy(client);
        return;
      }
      if (action === "close") await client.evaluate((client) => client.close());
      const copy = Array.from(buildProgressiveFormPdf());
      await client.evaluate(
        (client, bytes) => client.open(new Uint8Array(bytes), "next.pdf"),
        copy,
      );
      expect(await reading).toBe("DOCUMENT_NOT_LOADED");
      release();
      expect(
        await client.evaluate(async (client) => (await client.getPageText(1)).fullText),
      ).toContain(pageTitles[1]);
    } finally {
      release();
      await client.evaluate((client) => client.dispose());
      await client.dispose();
    }
  });
}
