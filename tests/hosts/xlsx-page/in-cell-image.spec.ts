import { expect, test } from "@playwright/test";
import { inCellImageWorkbook } from "../../../packages/core/tests/xlsx-page/in-cell-image-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("Excel placed-in-cell picture fills A1 without its cached value error #2533", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "in-cell-image.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(inCellImageWorkbook()),
  });
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const ratio = window.devicePixelRatio;
        const pixels =
          element.getContext("2d")?.getImageData(68 * ratio, 82 * ratio, 42 * ratio, 20 * ratio)
            .data ?? [];
        return Array.from(pixels).some(
          (r, i) => i % 4 === 0 && r === 34 && pixels[i + 1] === 102 && pixels[i + 2] === 170,
        );
      }),
    )
    .toBe(true);
  await expect(p.locator(".text-layer span").filter({ hasText: /^#VALUE!$/ })).toHaveCount(1);
  await captureSheet(p, info, 2533);
});
