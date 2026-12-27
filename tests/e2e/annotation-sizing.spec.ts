import { expect, test } from "@playwright/test";
import { evidence, openSample } from "./issue-viewer";

async function edit(page: import("@playwright/test").Page) {
  const v = await openSample(page);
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
  await v.locator("[data-action=undo]").click();
  await expect(mark).toHaveText("Original");
  await v.locator("[data-action=redo]").click();
  await expect(mark).toHaveText(text);
  expect(await mark.evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true);
});
