import { expect, test } from "@playwright/test";
import { openMore } from "../more-menu";
import { annotationPdf } from "./xlsx-cell/pdf-annot-fixture";

test("XFDF FreeText renders the last supported CSS color #4217", async ({ page }) => {
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <freetext page="0" name="invalid-later" rect="60,350,326,398"
      defaultstyle="font-size:18pt; color:#f00; color:invalid"><contents>Invalid second color</contents></freetext>
    <freetext page="0" name="valid-later" rect="60,290,326,338"
      defaultstyle="font-size:18pt; color:#f00; color:rgb(0%,0%,100%)"><contents>Valid second color</contents></freetext>
  </annots></xfdf>`;
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "freetext-color-cascade.pdf",
    mimeType: "application/pdf",
    buffer: annotationPdf([]),
  });
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  await openMore(page);
  await page.locator("#xfdf-picker").setInputFiles({
    name: "color-cascade.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(xfdf),
  });

  const labels = page.locator(".annot-freetext");
  await expect(labels.filter({ hasText: /^Valid second color$/ })).toHaveCSS(
    "color",
    "rgb(0, 0, 255)",
  );
  await expect(labels.filter({ hasText: /^Invalid second color$/ })).toHaveCSS(
    "color",
    "rgb(255, 0, 0)",
  );
});
