import { expect, test } from "@playwright/test";
import { savedSmartArtWorkbook } from "../../../packages/core/tests/xlsx-page/saved-smart-art-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("an XLSX Basic Process without its drawing cache paints both data labels and boxes #3745", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const labels = new Set(["자료 준비", "검토 완료", "[Unsupported SmartArt diagram]"]);
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (labels.has(text))
        this.canvas.dataset.process = `${this.canvas.dataset.process ?? ""}${text}=${x};`;
      if (max === undefined) fill.call(this, text, x, y);
      else fill.call(this, text, x, y, max);
    };
  });
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "process.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(savedSmartArtWorkbook(false, "process")),
  });
  const canvas = page.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-process", /자료 준비=[\d.]+;검토 완료=[\d.]+;/);
  const centers = ((await canvas.getAttribute("data-process")) ?? "")
    .split(";")
    .map((item) => Number(item.split("=")[1]));
  expect(centers[1]).toBeGreaterThan(centers[0] + 100);
  await expect(page.getByTestId("document-warnings-banner")).toHaveCount(0);
  await captureSheet(page, info, 3745);
});
