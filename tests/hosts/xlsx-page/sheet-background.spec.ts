import { expect, test } from "@playwright/test";
import { sheetBackgroundWorkbook } from "../../../packages/core/tests/xlsx-page/sheet-background-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("worksheet background repeats below cells without coloring its headers #2473", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "background.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(sheetBackgroundWorkbook()),
  });
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const ctx = element.getContext("2d");
        const dpr = window.devicePixelRatio;
        const qualifying = (x: number, y: number) => {
          const data =
            ctx?.getImageData(Math.round(x * dpr), Math.round(y * dpr), 16 * dpr, 1).data ?? [];
          return Array.from(data).some(
            (r, i) => i % 4 === 0 && r === 34 && data[i + 1] === 102 && data[i + 2] === 170,
          );
        };
        return [qualifying(55, 90), qualifying(260, 155), qualifying(55, 42)];
      }),
    )
    .toEqual([true, true, false]);
  await captureSheet(p, info, 2473);
});
