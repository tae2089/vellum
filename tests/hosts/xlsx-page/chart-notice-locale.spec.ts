import { expect, test } from "@playwright/test";
import { chartSheetWorkbook } from "../../../packages/core/tests/xlsx-page/chart-sheet-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("#3386 the open XLSX chart and thumbnails redraw their notices in the viewer language", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (/^(?:Unsupported chart series|지원하지 않는 차트 계열)/.test(text)) {
        this.canvas.dataset.notice = text;
      }
      if (max === undefined) original.call(this, text, x, y);
      else original.call(this, text, x, y, max);
    };
  });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer").first();
  await viewer.locator("#file-picker").setInputFiles({
    name: "chart.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(chartSheetWorkbook(undefined, true)),
  });
  const worksheet = viewer.locator('.page-slot[data-page="0"] canvas').first();
  const thumb = viewer.locator('.thumb-canvas[data-page="0"]');
  await expect(worksheet).toHaveAttribute("data-notice", "Unsupported chart series: radarChart");
  await expect(thumb).toHaveAttribute("data-notice", "Unsupported chart series: radarChart");
  await viewer.evaluate((host) => host.setAttribute("locale", "ko"));
  await expect(worksheet).toHaveAttribute("data-notice", "지원하지 않는 차트 계열: 방사형");
  await expect(thumb).toHaveAttribute("data-notice", "지원하지 않는 차트 계열: 방사형");
  await viewer.locator('.thumb-item[data-thumb-page="1"]').click();
  const chartSheet = viewer.locator('.page-slot[data-page="1"] canvas').first();
  await expect(chartSheet).toHaveAttribute("data-notice", "지원하지 않는 차트 계열: 방사형");
  await captureSheet(page, info, 3386);
});
