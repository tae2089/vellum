import { expect, test } from "@playwright/test";
import { evidence, openSample } from "./issue-viewer";

test("both annotation rows can scroll to their last tools at 390px #2269", async ({ page }) => {
  const v = await openSample(page);
  await page.setViewportSize({ width: 390, height: 750 });
  const rows = v.locator(".annotation-toolbar .toolbar-group");
  for (const row of await rows.all()) {
    await row.hover();
    await page.mouse.wheel(1050, 0);
    await expect.poll(() => row.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  }
  for (const selector of [
    "[data-action=import-xfdf]",
    "[data-action=export-xfdf]",
    "[data-action=add-watermark]",
    "button[data-tool=signature]",
  ]) {
    await expect(v.locator(selector)).toBeInViewport({ ratio: 0.98 });
  }
  await evidence(page, 2269);
  await v.locator("button[data-tool=signature]").click();
  await expect(v.locator("[data-sig-action=upload]")).toBeVisible();
});
