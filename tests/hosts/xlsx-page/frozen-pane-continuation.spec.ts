import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("frozen heading is painted and pinned on the second screen page #3400", async ({
  page,
}, info) => {
  const title = "고정 머리글";
  await page.addInitScript((label) => {
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text === label) this.canvas.dataset.frozenHeadingPaint = "1";
      if (max === undefined) fill.call(this, text, x, y);
      else fill.call(this, text, x, y, max);
    };
  }, title);
  const values = Array.from(
    { length: 430 },
    (_, i) =>
      `<row r="${i + 1}"><c r="A${i + 1}" t="str"><v>${i === 0 ? title : `작업 ${i + 1}`}</v></c></row>`,
  ).join("");
  await openStyledSheet(
    page,
    "",
    `<sheetViews><sheetView><pane state="frozen" ySplit="1" topLeftCell="A2"/></sheetView></sheetViews><sheetData>${values}</sheetData>`,
  );
  await page.getByRole("button", { name: "Next", exact: true }).click();
  const slot = page.locator('.page-slot[data-page="1"]');
  const canvas = slot.locator("canvas:not([data-xlsx-frozen])").first();
  await expect(canvas).toHaveAttribute("data-frozen-heading-paint", "1");
  const strip = slot.locator('canvas[data-xlsx-frozen="rows"]');
  await expect(strip).not.toHaveAttribute("width", "0");
  const viewport = page.locator(".viewport").first();
  await viewport.evaluate((view) => {
    const next = view.querySelector<HTMLElement>('.page-slot[data-page="1"]');
    if (next)
      view.scrollTop += next.getBoundingClientRect().top - view.getBoundingClientRect().top + 150;
  });
  await expect
    .poll(async () => {
      const [box, edge] = await Promise.all([strip.boundingBox(), viewport.boundingBox()]);
      return box && edge ? Math.abs(box.y - edge.y) : Infinity;
    })
    .toBeLessThan(4);
  await captureSheet(page, info, 3400);
});
