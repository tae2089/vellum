import { expect, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { openViewer } from "./pending-redaction-fixture";

/** Leaves an unsaved draft behind, then opens the page again as a returning user would. */
async function reopenWithDraft(page: Page) {
  const { viewer } = await openViewer(page, "save");
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    host.locale = "ko";
    host.warnOnUnload = false;
    host.autoRecover = true;
  });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const known = await indexedDB.databases();
        if (!known.some(({ name }) => name === "vellum-draft-recovery")) return 0;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("vellum-draft-recovery");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const [store] = db.objectStoreNames;
        const count = await new Promise<number>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        db.close();
        return count;
      }),
    )
    .toBe(1);
  await page.reload();
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    host.locale = "ko";
    host.autoRecover = true;
  });
  const banner = viewer.locator(".recovery-banner");
  await expect(banner).toBeVisible();
  return { viewer, banner };
}

test("the draft recovery prompt stands out and its buttons work #4627", async ({ page }) => {
  const { viewer, banner } = await reopenWithDraft(page);
  const restore = banner.locator('[data-action="restore-draft"]');
  const discard = banner.locator('[data-action="discard-draft"]');
  await expect(banner).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  // The message starts the row and the buttons end it, with restoring as the main choice.
  const [row, text, last] = await Promise.all(
    [banner, banner.locator("span"), discard].map((part) => part.boundingBox()),
  );
  if (!row || !text || !last) throw new Error("The recovery prompt has no layout");
  expect(last.x).toBeGreaterThan(text.x + text.width);
  expect(row.x + row.width - (last.x + last.width)).toBeLessThan(row.width * 0.05);
  const background = (el: Element) => getComputedStyle(el).backgroundColor;
  const main = await restore.evaluate(background);
  expect(main).not.toBe(await discard.evaluate(background));
  await restore.hover();
  await expect(restore).toHaveCSS("background-color", main);
  await expect(restore).not.toHaveCSS("color", main);

  await restore.click();
  await expect(banner).toBeHidden();
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
});

test("the draft recovery prompt fits a phone screen #4627", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const { banner } = await reopenWithDraft(page);
  const overflow = await banner.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await banner.locator('[data-action="discard-draft"]').click();
  await expect(banner).toBeHidden();
});
