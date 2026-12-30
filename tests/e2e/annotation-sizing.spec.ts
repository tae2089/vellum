import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

async function edit(page: import("@playwright/test").Page) {
  const v = await openSample(page);
  await annotate(v);
  await v.locator("button[data-tool=freeText]").click();
  await v.locator(".note-input").fill("Original");
  await v.locator('.annotation-layer[data-page="0"]').click({ position: { x: 140, y: 220 } });
  await v.locator(".annot-freetext").click();
  await v.locator("[data-action=edit-annotation]").click();
  return v;
}
test("multiline edits expand the saved rectangle in one undo step #2258", async ({ page }) => {
  const v = await edit(page);
  const mark = v.locator(".annot-freetext");
  const text = "First line\nSecond line\nThird line\nFourth line\nFifth line";
  await v.locator("dialog textarea").fill(text);
  await v.locator("[data-action=apply-annotation-edit]").click();
  await expect(mark).toHaveText(text);
  expect(await mark.evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true);
  await evidence(page, 2258);
  await annotate(v);
  await v.locator("[data-action=undo]").click();
  await expect(mark).toHaveText("Original");
  await v.locator("[data-action=redo]").click();
  await expect(mark).toHaveText(text);
  expect(await mark.evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true);
});
test("whitespace errors return focus and allow correction #2259", async ({ page }) => {
  const v = await edit(page);
  const input = v.locator("dialog textarea");
  await input.fill("   ");
  await v.locator("[data-action=apply-annotation-edit]").press("Enter");
  await expect(input).toBeFocused();
  await expect(v.locator("dialog [role=alert]")).toContainText("whitespace");
  await evidence(page, 2259);
  await input.fill("Revised");
  await v.locator("[data-action=apply-annotation-edit]").click();
  await expect(v.locator(".annot-freetext")).toHaveText("Revised");
});
test("closing an unchanged editor keeps Lit updates live #2259-lit", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const v = await edit(page);
  await v.locator("[data-action=apply-annotation-edit]").click();
  const mark = v.locator(".annot-freetext");
  const before = await mark.boundingBox();
  await v.locator(".annotation-move").press("ArrowDown");
  await expect
    .poll(async () => Math.round((await mark.boundingBox())?.y ?? 0))
    .toBe(Math.round((before?.y ?? 0) + 1));
  expect(errors).toEqual([]);
  if (process.env.VELLUM_EVIDENCE)
    await page.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2259-lit.png` });
});

test("Unicode separators expand the edited FreeText rectangle (#4195)", async ({ page }) => {
  const viewer = await edit(page);
  const mark = viewer.locator(".annot-freetext");
  const beforeHeight = (await mark.boundingBox())?.height ?? 0;
  await viewer.locator("dialog textarea").fill("A\u2028B\u2029C");
  await viewer.locator("[data-action=apply-annotation-edit]").click();
  await expect.poll(() => mark.textContent()).toBe("A\nB\nC");
  await expect
    .poll(async () => (await mark.boundingBox())?.height ?? 0)
    .toBeGreaterThan(beforeHeight);
  expect(await mark.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
});
