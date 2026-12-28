import { expect, test } from "@playwright/test";
import { shapeBulletsWorkbook } from "../../../packages/core/tests/xlsx-page/shape-bullets-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("XLSX shape paints its saved number sequence and linked picture marker #3403", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      this.canvas.dataset.list = `${this.canvas.dataset.list ?? ""}\n${text}`;
      if (max === undefined) fill.call(this, text, x, y);
      else fill.call(this, text, x, y, max);
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args: number[]) {
      if (source instanceof ImageBitmap && source.width === 8 && source.height === 8) {
        this.canvas.dataset.marker = args.map(Math.round).join(",");
      }
      Reflect.apply(draw, this, [source, ...args]);
    };
  });
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "list.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(shapeBulletsWorkbook()),
  });
  const canvas = page.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute(
    "data-list",
    /4\. 첫 번째 항목\n5\. 두 번째 항목\n그림 글머리\n▪ 문자 글머리\n일반 문단/,
  );
  await expect(canvas).toHaveAttribute("data-marker", /\d+,\d+,\d+,\d+/);
  await captureSheet(page, info, 3403);
});
