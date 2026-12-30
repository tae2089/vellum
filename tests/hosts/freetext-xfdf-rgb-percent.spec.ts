import { expect, test } from "@playwright/test";
import { openMore } from "../more-menu";
import { annotationPdf } from "./xlsx-cell/pdf-annot-fixture";

test("XFDF FreeText renders CSS percentage RGB like numeric RGB #4216", async ({ page }) => {
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <freetext page="0" name="percent" rect="60,350,316,398"
      defaultstyle="font-size:18pt; color:rgb(100%,0%,0%)"><contents>Percentage RGB</contents></freetext>
    <freetext page="0" name="numeric" rect="60,290,316,338"
      defaultstyle="font-size:18pt; color:rgb(255,0,0)"><contents>Numeric RGB</contents></freetext>
  </annots></xfdf>`;
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "freetext-rgb-percent.pdf",
    mimeType: "application/pdf",
    buffer: annotationPdf([]),
  });
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  await openMore(page);
  await page.locator("#xfdf-picker").setInputFiles({
    name: "rgb-percent.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(xfdf),
  });

  const labels = page.locator(".annot-freetext");
  await expect(labels.filter({ hasText: "Numeric RGB" })).toHaveCSS("color", "rgb(255, 0, 0)");
  await expect(labels.filter({ hasText: "Percentage RGB" })).toHaveCSS("color", "rgb(255, 0, 0)");
});
