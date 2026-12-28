import { expect, test } from "@playwright/test";
import {
  chartSheetTitle,
  chartSheetWorkbook,
} from "../../../packages/core/tests/xlsx-page/chart-sheet-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("a chart sheet paints the chart rather than a spreadsheet grid #2721", async ({
  page: p,
}, info) => {
  await p.addInitScript((title) => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === title) this.canvas.dataset.chartTitle = text;
      if (text === "A") this.canvas.dataset.sheetHeading = text;
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  }, chartSheetTitle);
  await p.goto("/");
  const picker = p.locator("#file-picker");
  await picker.setInputFiles({
    name: "chart.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(chartSheetWorkbook()),
  });
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  const canvas = p.locator('.page-slot[data-page="1"] canvas').first();
  await expect(canvas).toHaveAttribute("data-chart-title", chartSheetTitle);
  await expect(canvas).not.toHaveAttribute("data-sheet-heading", "A");
  await canvas.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await captureSheet(p, info, 2721);
});
