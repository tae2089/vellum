import { expect, test } from "@playwright/test";
import { fixtureWorkbookBytes } from "../../../packages/core/tests/xlsx-workbook-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

test("the print toolbar prepares exactly one paper for a 120-row 1-by-1 sheet #3398", async ({
  page,
}, info) => {
  await showPrintProof(page);
  const bytes = fixtureWorkbookBytes([
    {
      name: "요약 보고서",
      rows: Array.from({ length: 120 }, (_, i) => [`요약 ${i + 1}`, i + 1]),
      cols: '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>',
      tail: '<pageSetup orientation="portrait" fitToWidth="1" fitToHeight="1"/>',
    },
  ]);
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "fit.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  await expect(page.locator(".viewport canvas").first()).toBeVisible();
  const papers = await printFromToolbar(page);
  await expect(papers).toHaveCount(1);
  await captureSheet(page, info, 3398);
});
