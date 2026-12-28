import { expect, test } from "@playwright/test";
import {
  chartShapeLabel,
  chartUserShapesWorkbook,
} from "../../../packages/core/tests/xlsx-page/chart-user-shapes-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("linked chartDrawing paints its text box in the lower-right of an XLSX chart #3393", async ({
  page,
}, info) => {
  await page.addInitScript((label) => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, limit) {
      if (text === label) this.canvas.dataset.chartBox = `${x},${y}`;
      if (limit === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, limit);
    };
  }, chartShapeLabel);
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "marked.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(await chartUserShapesWorkbook()),
  });
  const canvas = page.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-chart-box", /\d+,\d+/);
  const [x, y] = ((await canvas.getAttribute("data-chart-box")) ?? "0,0").split(",").map(Number);
  expect(x).toBeGreaterThan(420);
  expect(y).toBeGreaterThan(380);
  await captureSheet(page, info, 3393);
});
