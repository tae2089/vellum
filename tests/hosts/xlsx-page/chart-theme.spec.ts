import { expect, test } from "@playwright/test";
import { chartSheetWorkbook } from "../../../packages/core/tests/xlsx-page/chart-sheet-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("linked XLSX chart bars use the workbook custom accent color #2521", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "theme.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(chartSheetWorkbook("B32D66")),
  });
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  const canvas = p.locator('.page-slot[data-page="1"] canvas').first();
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const x = Math.round(element.width * 0.75);
        const y = Math.round(element.height * 0.5);
        return Array.from(element.getContext("2d")?.getImageData(x, y, 1, 1).data ?? []);
      }),
    )
    .toEqual([179, 45, 102, 255]);
  await canvas.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await captureSheet(p, info, 2521);
});
