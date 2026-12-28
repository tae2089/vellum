import { expect, test } from "@playwright/test";
import { captureSlide, openSlide, row, table } from "../pptx-table-fixture";

test("#2870 table cell uses explicit tabs and highlights the painted text", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
      if (text === "Needle")
        document.documentElement.setAttribute("data-tab-x", String(Math.round(x)));
      fillText.call(this, text, x, y);
    };
  });
  const pPr =
    '<a:pPr><a:tabLst><a:tab pos="762000" algn="l"/><a:tab pos="1905000" algn="r"/></a:tabLst></a:pPr>';
  const cell = `<a:tc><a:txBody><a:p>${pPr}<a:r><a:rPr sz="1800"/><a:t>A\tNeedle\tEnd</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  const canvas = await openSlide(page, table(row(cell, 80), [260], 80));
  await expect(page.locator("html")).toHaveAttribute("data-tab-x", "105");
  await page.locator('[data-action="toggle-search"]').click();
  await page.locator(".search-input").fill("Needle");
  await page.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = page.locator(".page-slot .search-hit");
  await expect(hit).toHaveCount(1);
  const rect = await hit.boundingBox();
  const slide = await canvas.boundingBox();
  if (!rect || !slide) throw new Error("Missing search highlight");
  expect(((rect.x - slide.x) * 720) / slide.width).toBeCloseTo(105, 0);
  await captureSlide(page, info, 2870);
});
