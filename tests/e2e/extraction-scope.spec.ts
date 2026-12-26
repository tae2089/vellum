import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { checkPageDisplay } from "./extracted-page-display";
import { checkPageSearch } from "./extracted-page-search";
import { markerPdf, sourceA, sourceB } from "./page-marker-fixture";
import { replaceDocument } from "./replace-document";

const original = [...sourceA, ...sourceB];
const all = original.map((_, index) => index);

async function openViewer(page: Page, buffer: Buffer) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, { name: "sample.pdf", mimeType: "application/pdf", buffer });
  return viewer;
}

async function extractOne(viewer: Locator, index: number) {
  const thumb = viewer.locator(`[data-thumb-page="${index}"]`);
  await thumb.hover();
  const [download] = await Promise.all([
    viewer.page().waitForEvent("download"),
    thumb.locator('[data-page-action="extract"]').click(),
  ]);
  try {
    return await readFile(await download.path());
  } finally {
    await download.delete();
  }
}

async function extractMany(viewer: Locator, selection: number[]) {
  const result = await viewer.evaluate(async (el, selected) => {
    const engine = (el as VellumViewerElement).getEngine();
    return Array.from(await engine.extractPages(selected));
  }, selection);
  return Buffer.from(result);
}

async function search(viewer: Locator, selected: number[]) {
  const result = await checkPageSearch(viewer, original, selected);
  expect(result).toEqual(
    all.map((index) => ({
      sourcePage: index + 1,
      foundPages: selected.includes(index) ? [selected.indexOf(index) + 1] : [],
      status: "match",
    })),
  );
  return result;
}

for (const scenario of ["thumbnail", "sdk"] as const) {
  test(`extraction through ${scenario} preserves the selected display and search scope (#1169)`, async ({
    page,
    context,
  }) => {
    const viewer = await openViewer(page, Buffer.from(markerPdf(original)));
    const before = await search(viewer, all);
    const selected = scenario === "thumbnail" ? [1] : [0, 2, 4];
    const bytes =
      scenario === "thumbnail"
        ? await extractOne(viewer, selected[0])
        : await extractMany(viewer, selected);

    const copyPage = await context.newPage();
    try {
      const copy = await openViewer(copyPage, bytes);
      const expected = selected.map((index) => original[index]);
      const display = await checkPageDisplay(copy, expected);
      expect(display).toEqual(selected.map((_, index) => ({ page: index + 1, display: "match" })));
      await search(copy, selected);
    } finally {
      await copyPage.close();
    }
    expect(await search(viewer, all)).toEqual(before);
  });
}

test("changing just the expected color or text fails the display check (#1169)", async ({
  page,
}) => {
  const viewer = await openViewer(page, Buffer.from(markerPdf([original[0]])));
  const [first, other] = original;
  for (const changed of [
    { ...first, color: other.color },
    { ...first, marker: other.marker },
  ]) {
    expect(await checkPageDisplay(viewer, [changed])).toEqual([{ page: 1, display: "mismatch" }]);
  }
});

test("failed open or query cannot confirm an excluded page (#1169)", async ({ page }) => {
  const viewer = await openViewer(page, Buffer.from(markerPdf([original[0]])));
  await search(viewer, [0]);
  await viewer.evaluate((el, excluded) => {
    const engine = (el as VellumViewerElement).getEngine();
    const originalSearch = engine.search.bind(engine);
    engine.search = async (query, options) => {
      if (query === excluded) throw new Error("Simulated search interruption");
      return originalSearch(query, options);
    };
  }, original[1].marker);
  await expect(checkPageSearch(viewer, original, [0])).rejects.toThrow();

  await page.reload();
  await expect(viewer).toBeVisible();
  const failed = await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    let reported = false;
    host.addEventListener(
      "viewer-error",
      () => {
        reported = true;
      },
      { once: true },
    );
    await host.loadDocument(
      new File(["%PDF-1.7\n%%EOF\n"], "invalid.pdf", { type: "application/pdf" }),
    );
    return reported && !host.getEngine().getState().loaded;
  });
  expect(failed).toBe(true);
  await expect(checkPageSearch(viewer, original, [0])).rejects.toThrow();
});
