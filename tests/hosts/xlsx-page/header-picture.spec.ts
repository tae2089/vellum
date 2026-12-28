import { expect, test } from "@playwright/test";
import { headerPictureWorkbook } from "../../../packages/core/tests/xlsx-page/header-picture-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

test("print paper displays the saved logo at the left header and right footer #3552", async ({
  page,
}, info) => {
  await showPrintProof(page);
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "report.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(headerPictureWorkbook()),
  });
  await expect(page.locator('.page-slot[data-page="0"] canvas').first()).toBeVisible();
  const papers = await printFromToolbar(page);
  await expect(papers).toHaveCount(1);
  await expect
    .poll(() =>
      papers.first().evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext("2d");
        const blue = (x: number, y: number, w: number, h: number) => {
          const data = ctx?.getImageData(x, y, w, h).data ?? [];
          return data.some(
            (r, i) =>
              i % 4 === 0 && r < 70 && data[i + 1] > 75 && data[i + 1] < 130 && data[i + 2] > 140,
          );
        };
        return [blue(12, 4, 40, 12), blue(canvas.width - 51, canvas.height - 18, 40, 16)];
      }),
    )
    .toEqual([true, true]);
  await captureSheet(page, info, 3552);
});
