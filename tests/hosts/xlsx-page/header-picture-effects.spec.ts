import { expect, test } from "@playwright/test";
import { headerPictureWorkbook } from "../../../packages/core/tests/xlsx-page/header-picture-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

for (const effect of ["gray", "mono"] as const) {
  test(`print paper applies cropped VML header picture and ${effect} without recoloring footer #3759`, async ({
    page,
  }, info) => {
    await showPrintProof(page);
    await page.goto("/");
    await page.locator("#file-picker").setInputFiles({
      name: "report.xlsx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(headerPictureWorkbook(false, effect)),
    });
    await expect(page.locator('.page-slot[data-page="0"] canvas').first()).toBeVisible();
    const papers = await printFromToolbar(page);
    const colors = await papers.first().evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext("2d");
      const color = (x: number, y: number) =>
        Array.from(ctx?.getImageData(x, y, 1, 1).data ?? []).slice(0, 3);
      return [color(22, 10), color(37, 10), color(161, canvas.height - 12)];
    });
    for (const pixel of colors.slice(0, 2)) {
      expect(Math.max(...pixel) - Math.min(...pixel)).toBeLessThan(4);
      if (effect === "gray") {
        expect(pixel[0]).toBeGreaterThan(40);
        expect(pixel[0]).toBeLessThan(145);
      } else expect(pixel[0]).toBeLessThan(5);
    }
    expect(colors[2][2] - colors[2][0]).toBeGreaterThan(80);
    if (effect === "gray") await captureSheet(page, info, 3759);
  });
}
