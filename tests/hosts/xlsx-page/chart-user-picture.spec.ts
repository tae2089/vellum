import { expect, test } from "@playwright/test";
import { chartUserPictureWorkbook } from "../../../packages/core/tests/xlsx-page/chart-user-picture-fixture";
import { captureSheet } from "../xlsx-style-fixture";

for (const mode of ["linked", "missing", "external", "corrupt"] as const) {
  test(`XLSX chart drawing renders only a local picture relationship (${mode}) #3734`, async ({
    page,
  }, info) => {
    await page.addInitScript(() => {
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args: number[]) {
        if (source instanceof ImageBitmap && source.width === 8 && source.height === 8) {
          this.canvas.dataset.chartBadge = args.slice(-4).map(Math.round).join(",");
        }
        Reflect.apply(draw, this, [source, ...args]);
      };
      const text = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (value, x, y, max) {
        if (value === "검토 지점") this.canvas.dataset.chartLabel = value;
        if (value.includes("user shapes")) this.canvas.dataset.chartMissingPicture = value;
        if (max === undefined) text.call(this, value, x, y);
        else text.call(this, value, x, y, max);
      };
    });
    await page.goto("/");
    await page.locator("#file-picker").setInputFiles({
      name: "badge.xlsx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(await chartUserPictureWorkbook(mode)),
    });
    const canvas = page.locator('.page-slot[data-page="0"] canvas').first();
    await expect(canvas).toHaveAttribute("data-chart-label", "검토 지점");
    if (mode === "linked") {
      await expect(canvas).toHaveAttribute("data-chart-badge", /^\d+,\d+,\d+,\d+$/);
      const [x, y, w, h] = ((await canvas.getAttribute("data-chart-badge")) ?? "")
        .split(",")
        .map(Number);
      expect(x).toBeGreaterThan(380);
      expect(y).toBeLessThan(330);
      expect(w).toBeGreaterThan(70);
      expect(h).toBeGreaterThan(50);
      expect(await canvas.getAttribute("data-chart-missing-picture")).toBeNull();
      await captureSheet(page, info, 3734);
    } else {
      await expect(canvas).toHaveAttribute("data-chart-missing-picture", /user shapes/);
      expect(await canvas.getAttribute("data-chart-badge")).toBeNull();
    }
  });
}
