import { expect, test } from "@playwright/test";
import { openComments } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

test("nested and detached XFDF replies remain readable #2262", async ({ page }) => {
  const v = await openSample(page);
  await v.locator("#xfdf-picker").setInputFiles({
    name: "thread.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(`<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
<text name="first" page="0" rect="80,480,104,504"><contents>Root 111</contents></text>
<text name="second" page="0" rect="145,480,169,504" inreplyto="first"><contents>Child 222</contents></text>
<text name="third" page="0" rect="230,480,254,504" inreplyto="second"><contents>Nested 333</contents></text>
<text name="solo" page="1" rect="100,560,124,584" inreplyto="absent"><contents>Orphan 444</contents></text>
</annots></xfdf>
`),
  });
  await openComments(v);
  await expect(v.locator(".review-item")).toHaveCount(2);
  await expect(v.locator(".review-reply-body")).toHaveText(["Child 222", "Nested 333"]);
  await expect(v.locator("[data-review-id=solo]")).toContainText("Orphan 444");
  await expect(v.locator("[data-review-id=solo]")).toContainText("without a reachable original");
  await evidence(page, 2262);
});
