import { expect, test } from "@playwright/test";
import { captureSlide, cell, openSlide, row, table } from "../pptx-table-fixture";

test("#2879 a plain table cell highlights the matching text rather than the entire cell", async ({
  page,
}, info) => {
  const canvas = await openSlide(page, table(row(cell("A needle tail"), 75), [200], 75));
  await page.locator('[data-action="toggle-search"]').click();
  await page.locator(".search-input").fill("needle");
  await page.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = page.locator(".page-slot .search-hit");
  await expect(hit).toHaveCount(1);
  const rect = await hit.boundingBox();
  const slide = await canvas.boundingBox();
  if (!rect || !slide) throw new Error("Missing highlight rectangle");
  const scale = slide.width / 720;
  expect((rect.x - slide.x) / scale).toBeGreaterThan(48);
  expect((rect.x - slide.x) / scale).toBeLessThan(75);
  expect(rect.height / scale).toBeLessThan(30);
  await captureSlide(page, info, 2879);
});
