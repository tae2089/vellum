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

test("the sidebar closes when the viewer becomes narrow, and stays as the user sets it #4582", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 750 });
  const v = await openSample(page);
  const open = () => v.evaluate((el) => (el as HTMLElement & { sidebarOpen: boolean }).sidebarOpen);
  const width = () => v.evaluate((el) => el.clientWidth);
  await expect.poll(open).toBe(true);

  await page.setViewportSize({ width: 390, height: 750 });
  await expect.poll(open).toBe(false);

  // Opened again on purpose: another change within the narrow range keeps it.
  await v.evaluate((el) => {
    (el as HTMLElement & { sidebarOpen: boolean }).sidebarOpen = true;
  });
  await page.setViewportSize({ width: 430, height: 750 });
  await expect.poll(width).toBeGreaterThan(390);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  expect(await open()).toBe(true);
});
