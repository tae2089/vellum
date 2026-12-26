import { expect, type Locator, type Page, test } from "@playwright/test";
import type { NormalizedRect, SearchOptions } from "../../packages/core/src/types.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildSearchOrderPdf } from "../../scripts/pdf-search-order-fixture.mjs";
import { replaceDocument } from "./replace-document";

const modes = [
  { name: "literal", query: "cooperate", regex: false },
  { name: "regex", query: "coop[e]rate", regex: true },
];

async function openDocument(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "search-order.pdf",
    mimeType: "application/pdf",
    buffer: buildSearchOrderPdf(),
  });
  await expect(viewer.locator(".text-layer")).toContainText("cooperate");
  const text = await viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    return (await engine.getPageText(0)).fullText;
  });
  expect(text.trim().split(/\r?\n/)).toEqual(["coop", "erate", "cooperate"]);
  return viewer;
}

function search(viewer: Locator, query: string, options?: SearchOptions) {
  return viewer.evaluate(
    async (el, { query, options }) => {
      const engine = (el as VellumViewerElement).getEngine();
      return (await engine.search(query, options)).matches;
    },
    { query, options },
  );
}

function expectRows(rects: NormalizedRect[], index: 1 | 2) {
  // Line baselines are 130, 184 and 376 points from the top of a 480-point page.
  const baselines = index === 1 ? [130, 184] : [376];
  expect(rects).toHaveLength(baselines.length);
  for (const [line, rect] of rects.entries()) {
    const center = (rect.top + rect.height / 2) * 480;
    expect(center).toBeGreaterThan(baselines[line] - 30);
    expect(center).toBeLessThan(baselines[line] + 8);
    expect(rect.width).toBeGreaterThan(0.1);
    expect(rect.height).toBeGreaterThan(0);
  }
}

async function activeRects(viewer: Locator) {
  return viewer.locator(".search-layer").evaluate((layer) => {
    const bounds = layer.getBoundingClientRect();
    return Array.from(layer.querySelectorAll(".search-hit.active"), (hit) => {
      const box = hit.getBoundingClientRect();
      return {
        left: (box.left - bounds.left) / bounds.width,
        top: (box.top - bounds.top) / bounds.height,
        width: box.width / bounds.width,
        height: box.height / bounds.height,
      };
    });
  });
}

for (const { name, query, regex } of modes) {
  test(`public PDF ${name} search returns the two-line match first, including case-sensitive queries (#1541)`, async ({
    page,
  }) => {
    const viewer = await openDocument(page);
    const options = regex ? { regex: true } : undefined;
    const matches = await search(viewer, query, options);
    expect(matches.map(({ pageIndex }) => pageIndex)).toEqual([0, 0]);
    expectRows(matches[0].rects, 1);
    expectRows(matches[1].rects, 2);

    const sensitive = { ...options, caseSensitive: true };
    expect(await search(viewer, query, sensitive)).toEqual(matches);
    expect(await search(viewer, query.toUpperCase(), options)).toEqual(matches);
    expect(await search(viewer, query.toUpperCase(), sensitive)).toEqual([]);
  });

  test(`Enter, Next and Prev follow reading order for PDF ${name} hits (#1541)`, async ({
    page,
  }) => {
    const viewer = await openDocument(page);
    await viewer.locator('[data-action="toggle-search"]').click();
    const bar = viewer.getByRole("search");
    const input = bar.getByRole("textbox");
    const previous = bar.getByRole("button", { name: "Prev", exact: true });
    const next = bar.getByRole("button", { name: "Next", exact: true });
    const toggle = bar.locator('[data-action="toggle-regex"]');
    if (regex) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", String(regex));
    await input.fill(query);
    await input.press("Enter");
    await expect(bar.getByRole("status")).toHaveText("1 / 2");
    const sdk = await search(viewer, query, { regex });

    async function expectActive(index: 1 | 2) {
      await expect(bar.getByRole("status")).toHaveText(`${index} / 2`);
      await expect(viewer.locator(".search-hit")).toHaveCount(3);
      await expect(viewer.locator(".search-hit.active")).toHaveCount(index === 1 ? 2 : 1);
      const rects = await activeRects(viewer);
      expectRows(rects, index);
      for (const [line, rect] of rects.entries()) {
        const expected = sdk[index - 1].rects[line];
        for (const key of ["left", "top", "width", "height"] as const) {
          expect(rect[key]).toBeCloseTo(expected[key], 3);
        }
      }
    }

    await expectActive(1);
    await next.click();
    await expectActive(2);
    await previous.click();
    await expectActive(1);
    await previous.click();
    await expectActive(2);
    await input.press("Enter");
    await expectActive(1);
  });
}
