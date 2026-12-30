import { expect, test } from "@playwright/test";
import { openMore } from "../more-menu";
import { annotationPdf } from "./xlsx-cell/pdf-annot-fixture";

test("XFDF FreeText renders the font size and color outside PDF comments #4212", async ({
  page,
}) => {
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <freetext page="0" name="appearance" rect="60,350,316,398"
      defaultappearance="/F1 12 Tf 0 g % /F2 36 Tf 1 g"><contents>Imported</contents></freetext>
    <freetext page="0" name="control" rect="60,290,316,338"
      defaultappearance="/F1 12 Tf 0 g"><contents>Control</contents></freetext>
  </annots></xfdf>`;
  await page.goto("/");
  await page.locator("#file-picker").setInputFiles({
    name: "freetext-appearance.pdf",
    mimeType: "application/pdf",
    buffer: annotationPdf([]),
  });
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  await openMore(page);
  await page.locator("#xfdf-picker").setInputFiles({
    name: "appearance.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(xfdf),
  });

  const imported = page.locator(".annot-freetext").filter({ hasText: "Imported" });
  const control = page.locator(".annot-freetext").filter({ hasText: "Control" });
  await expect(imported).toHaveCSS("color", "rgb(0, 0, 0)");
  const expectedSize = await control.evaluate((node) => getComputedStyle(node).fontSize);
  await expect(imported).toHaveCSS("font-size", expectedSize);
});
