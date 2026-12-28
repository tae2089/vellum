import { expect, test } from "@playwright/test";
import { savedSmartArtWorkbook } from "../../../packages/core/tests/xlsx-page/saved-smart-art-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("worksheet paints saved SmartArt text and shapes in place #3404", async ({ page }, info) => {
  await page.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, limit) {
      if (/자료 확인|결과 정리|Unsupported SmartArt/.test(text))
        this.canvas.dataset.diagram = `${this.canvas.dataset.diagram ?? ""} ${text}`;
      if (limit === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, limit);
    };
  });
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "diagram.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(savedSmartArtWorkbook()),
  });
  const canvas = page.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-diagram", /자료 확인.*결과 정리/);
  await expect(canvas).not.toHaveAttribute("data-diagram", /Unsupported SmartArt/);
  await expect(page.getByTestId("document-warnings-banner")).toHaveCount(0);
  await captureSheet(page, info, 3404);
});
