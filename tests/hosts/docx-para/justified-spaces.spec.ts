import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

const section =
  '<w:sectPr><w:pgSz w:w="5000" w:h="9000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>';
const row = (props = "") =>
  `<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:sz w:val="44"/>${props}</w:rPr><w:t>ALPHA BETA WIDEWORD</w:t></w:r></w:p>`;

test("DOCX search and selection keep stretched spaces #2882", async ({ page }, info) => {
  await openTable(page, row() + section);
  await page.locator('[data-action="toggle-search"]').click();
  await page.locator(".search-input").fill("ALPHA BETA");
  await page.getByRole("search").getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".search-count")).toContainText("1 / 1");
  await expect(page.locator(".search-hit.active").first()).toBeVisible();
  const selected = await page
    .locator(".page-slot .text-layer")
    .first()
    .evaluate((layer) => {
      // WebKit hides shadow-tree selections from `getSelection()`, so read the range itself.
      const range = document.createRange();
      range.selectNodeContents(layer);
      return range.toString();
    });
  expect(selected).toContain("ALPHA BETA");
  await captureTable(page, info, 2882);
});

test("DOCX paints decorations across expanded justification gaps #2881", async ({ page }, info) => {
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    [
      '<w:u w:val="single" w:color="B00000"/>',
      '<w:strike/><w:color w:val="B00000"/>',
      '<w:highlight w:val="yellow"/>',
      '<w:shd w:fill="66BBEE"/>',
    ]
      .map(row)
      .join("") + section,
  );
  const ends = (await readTextPaint(page)).filter(({ text }) => text === "BETA").slice(0, 4);
  expect(ends).toHaveLength(4);
  const decorationInk = await canvas.evaluate((element: HTMLCanvasElement, points) => {
    const ctx = element.getContext("2d");
    const isMarkColor = (row: number, r: number, g: number, b: number) => {
      if (row < 2) return r > g + 30 && r > b + 30;
      if (row === 2) return r > 200 && g > 200 && b < 180;
      return b > r + 50 && g > r + 30;
    };
    return points.map(({ x, y }, row) => {
      const pixels = ctx?.getImageData(Math.round(x - 7), Math.round(y - 18), 3, 27).data ?? [];
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i] ?? 255;
        const g = pixels[i + 1] ?? 255;
        const b = pixels[i + 2] ?? 255;
        if (isMarkColor(row, r, g, b)) return true;
      }
      return false;
    });
  }, ends);
  expect(decorationInk).toEqual([true, true, true, true]);
  await captureTable(page, info, 2881);
});
