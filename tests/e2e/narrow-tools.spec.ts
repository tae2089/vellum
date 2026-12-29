import { expect, test } from "@playwright/test";
import { annotate, openMore } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

test("every annotation tool can be reached at 390px #2269", async ({ page }) => {
  const v = await openSample(page);
  await page.setViewportSize({ width: 390, height: 750 });
  await annotate(v);
  await openMore(v);
  for (const action of ["import-xfdf", "export-xfdf", "add-watermark"]) {
    await expect(v.locator(`[data-action=${action}]`)).toBeInViewport({ ratio: 0.98 });
  }
  await page.keyboard.press("Escape");
  const signature = v.locator("button[data-tool=signature]");
  await signature.scrollIntoViewIfNeeded();
  await expect(signature).toBeInViewport({ ratio: 0.98 });
  await evidence(page, 2269);
  await signature.click();
  await expect(v.locator("[data-sig-action=upload]")).toBeVisible();
});
