import { expect, test } from "@playwright/test";
import { fixtureWorkbookBytes } from "../../../packages/core/tests/xlsx-workbook-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

test("the whole XLSX sheet chooses one fit scale across two printed continuation pages #3398", async ({
  page,
}, info) => {
  await showPrintProof(page);
  await page.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      const field =
        text === "표식 첫 쪽" ? "fitFirst" : text === "표식 둘째 쪽" ? "fitSecond" : undefined;
      if (field && !this.canvas.isConnected) {
        const { a, b } = this.getTransform();
        document.documentElement.dataset[field] = String(Math.hypot(a, b));
      }
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const rows = Array.from({ length: 430 }, (_, i) => [
    i === 0 ? "표식 첫 쪽" : i === 400 ? "표식 둘째 쪽" : `기록 ${i + 1}`,
    "검토",
  ]);
  const bytes = fixtureWorkbookBytes([
    {
      name: "활동 기록",
      rows,
      cols: '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>',
      tail: '<pageSetup orientation="portrait" fitToWidth="1" fitToHeight="1"/>',
    },
  ]);
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "fit.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  await expect(page.locator(".viewport canvas").first()).toBeVisible();
  const papers = await printFromToolbar(page);
  await expect(papers).toHaveCount(2);
  const scales = await page.evaluate(() =>
    [document.documentElement.dataset.fitFirst, document.documentElement.dataset.fitSecond].map(
      Number,
    ),
  );
  expect(scales[0]).toBeGreaterThan(0);
  expect(scales[1]).toBeCloseTo(scales[0], 6);
  await captureSheet(page, info, 3398);
});
