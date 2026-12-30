import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { comments, openFile, sample } from "./edit-fixture";

test("filters annotation authors by canonical Unicode spelling #4253", async ({ page }) => {
  await openFile(page, sample);
  const viewer = page.locator("vellum-viewer");
  await annotate(viewer);
  const nfc = "가";
  const nfd = nfc.normalize("NFD");
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <text page="0" name="author-normalization" title="${nfc}" rect="32,32,52,52">
      <contents>Canonical author note</contents>
    </text>
  </annots></xfdf>`;
  const imported = await viewer.evaluate((el, xml) => {
    const api = el as HTMLElement & { importXfdf(xml: string): Promise<number> };
    return api.importXfdf(xml);
  }, xfdf);
  expect(imported).toBe(1);
  await comments(page);
  const card = viewer.locator(".review-item").filter({ hasText: "Canonical author note" });
  const filter = viewer.locator(".review-filter-input");
  await expect(card).toBeVisible();
  await filter.fill(nfd);
  await expect(card).toBeVisible();
  await filter.fill("다른 작성자");
  await expect(card).toHaveCount(0);
  await filter.fill(nfc);
  await expect(card).toBeVisible();
});
