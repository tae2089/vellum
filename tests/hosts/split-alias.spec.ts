import { expect, test } from "@playwright/test";
import { openComments } from "../more-menu";
import { button, comments, evidence, openFile, sample } from "./edit-fixture";

test("split panes remember independent reviewer masking choices #2380", async ({ page: p }) => {
  await openFile(p, sample, true);
  await p.locator("#xfdf-picker").setInputFiles({
    name: "review.xfdf",
    mimeType: "application/vnd.adobe.xfdf",
    buffer: Buffer.from(`<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
<text name="lead" title="Alpha" page="0" rect="80,480,104,504"><contents>Origin</contents></text>
<text name="follow" title="Bravo" page="1" rect="145,480,169,504" inreplyto="lead"><contents>Response</contents></text>
</annots></xfdf>`),
  });
  await comments(p);
  const primary = p.locator('[data-pane="primary"]');
  const side = p.locator('[data-pane="secondary"]');
  const mask = "[data-action=toggle-mask-authors]";
  const split = button(p, "Split View");
  await expect(primary).toContainText("Alpha");
  await primary.locator(mask).check();
  async function showSide() {
    await split.click();
    await expect(side.locator(".doc-title")).toBeVisible();
    await openComments(side);
    await expect(side.locator(".review-reply")).toContainText("Response");
  }
  await showSide();
  await side.locator(mask).check();
  for (const pane of [primary, side]) await expect(pane).not.toContainText(/Alpha|Bravo/);
  await split.click();
  await expect(side).toHaveCount(0);
  await showSide();
  for (const pane of [primary, side]) {
    await expect(pane.locator(mask)).toBeChecked();
    await expect(pane).toContainText("Reviewer 1");
    await expect(pane).not.toContainText(/Alpha|Bravo/);
  }
  await evidence(p, 2380);
  await side.locator(mask).uncheck();
  await split.click();
  await expect(side).toHaveCount(0);
  await showSide();
  await expect(side.locator(mask)).not.toBeChecked();
  await expect(side).toContainText("Bravo");
  await expect(primary.locator(mask)).toBeChecked();
  await expect(primary).not.toContainText(/Alpha|Bravo/);
});
