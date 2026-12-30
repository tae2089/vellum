import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { comments, openFile, sample } from "./edit-fixture";

test("renders the same representative for a cyclic review thread #4254", async ({ page }) => {
  await openFile(page, sample);
  const viewer = page.locator("vellum-viewer");
  await annotate(viewer);
  const xfdf = `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
    <text page="0" name="b" inreplyto="a" title="Beta" rect="52,52,72,72">
      <contents>Beta note</contents>
    </text>
    <text page="0" name="a" inreplyto="b" title="Alpha" rect="32,32,52,52">
      <contents>Alpha note</contents>
    </text>
  </annots></xfdf>`;
  const imported = await viewer.evaluate((el, xml) => {
    const api = el as HTMLElement & { importXfdf(xml: string): Promise<number> };
    return api.importXfdf(xml);
  }, xfdf);
  expect(imported).toBe(2);
  await comments(page);
  const card = viewer.locator(".review-item");
  const filter = viewer.locator(".review-filter-input");
  await expect(card).toHaveCount(1);
  await expect(card.locator(".review-author").first()).toHaveText("Alpha");
  await expect(card.locator(".review-reply")).toHaveCount(1);
  await expect(card.locator(".review-reply")).toContainText("Beta note");
  await filter.fill("Beta");
  await expect(card).toHaveCount(0);
  await filter.fill("Alpha");
  await expect(card).toHaveCount(1);
});
