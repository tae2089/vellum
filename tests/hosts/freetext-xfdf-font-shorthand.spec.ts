import { expect, test } from "@playwright/test";
import { openMore } from "../more-menu";
import { annotationPdf } from "./xlsx-cell/pdf-annot-fixture";

test("XFDF FreeText renders font shorthand size separately from line height #4214", async ({
  page,
}) => {
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <freetext page="0" name="unitless" rect="60,350,316,398"
      defaultstyle="font:italic 18pt/1.2 Helvetica; color:#000000"><contents>18pt/1.2</contents></freetext>
    <freetext page="0" name="points" rect="60,290,316,338"
      defaultstyle="font:18pt / 24pt 'Studio / Family'; color:#000000"><contents>18pt / 24pt</contents></freetext>
    <freetext page="0" name="control" rect="60,230,316,278"
      defaultstyle="font-size:18pt; color:#000000"><contents>18pt control</contents></freetext>
  </annots></xfdf>`;
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "freetext-font-shorthand.pdf",
    mimeType: "application/pdf",
    buffer: annotationPdf([]),
  });
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  await openMore(page);
  await page.locator("#xfdf-picker").setInputFiles({
    name: "font-shorthand.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(xfdf),
  });

  const labels = page.locator(".annot-freetext");
  const controlSize = await labels
    .filter({ hasText: "18pt control" })
    .evaluate((node) => getComputedStyle(node).fontSize);
  await expect(labels.filter({ hasText: "18pt/1.2" })).toHaveCSS("font-size", controlSize);
  await expect(labels.filter({ hasText: "18pt / 24pt" })).toHaveCSS("font-size", controlSize);
});
