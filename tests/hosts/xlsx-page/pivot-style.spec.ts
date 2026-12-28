import { expect, test } from "@playwright/test";
import {
  pivotBodyWorkbook,
  pivotStyleWorkbook,
} from "../../../packages/core/tests/xlsx-page/pivot-style-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("pivot cached header is theme blue and the total is bold #2495", async ({ page: p }, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === "Grand Total") this.canvas.dataset.totalFont = this.font;
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "pivot.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(pivotStyleWorkbook()),
  });
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const k = window.devicePixelRatio;
        return Array.from(element.getContext("2d")?.getImageData(110 * k, 70 * k, 1, 1).data ?? []);
      }),
    )
    .toEqual([68, 114, 196, 255]);
  await expect(canvas).toHaveAttribute("data-total-font", /bold|700/);
  await captureSheet(p, info, 2495);
});

test("pivot stripes and subtotal appear alongside the bold grand total column #2495", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, limit) {
      if (text === "8") this.canvas.dataset.totalCell = this.font;
      if (limit === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, limit);
    };
  });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "bands.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(pivotBodyWorkbook()),
  });
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-total-cell", /bold|700/);
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const scale = window.devicePixelRatio;
        return Array.from(
          element.getContext("2d")?.getImageData(175 * scale, 150 * scale, 1, 1).data ?? [],
        );
      }),
    )
    .toEqual([180, 199, 231, 255]);
  await captureSheet(p, info, 2495);
});
