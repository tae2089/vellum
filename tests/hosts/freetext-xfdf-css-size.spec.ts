import { expect, test } from "@playwright/test";
import { openMore } from "../more-menu";
import { annotationPdf } from "./xlsx-cell/pdf-annot-fixture";

test("XFDF FreeText converts mixed-case CSS pixel sizes to PDF points #4213", async ({ page }) => {
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <freetext page="0" name="px" rect="60,350,316,398"
      defaultstyle="font-size:16px"><contents>16px</contents></freetext>
    <freetext page="0" name="mixed" rect="60,290,316,338"
      defaultstyle="font-size:20pt; font-size:16pX"><contents>16pX</contents></freetext>
    <freetext page="0" name="pt" rect="60,230,316,278"
      defaultstyle="font-size:12pt"><contents>12pt</contents></freetext>
  </annots></xfdf>`;
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "css-freetext.pdf",
    mimeType: "application/pdf",
    buffer: annotationPdf([]),
  });
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  await openMore(page);
  await page.locator("#xfdf-picker").setInputFiles({
    name: "freetext-css-size.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(xfdf),
  });

  const labels = page.locator(".annot-freetext");
  const controlSize = await labels
    .filter({ hasText: /^\s*12pt\s*$/ })
    .evaluate((node) => getComputedStyle(node).fontSize);
  await expect(labels.filter({ hasText: /^\s*16px\s*$/ })).toHaveCSS("font-size", controlSize);
  await expect(labels.filter({ hasText: /^\s*16pX\s*$/ })).toHaveCSS("font-size", controlSize);
});
