import { readFile } from "node:fs/promises";
import { expect, type Locator, test } from "@playwright/test";
import { evidence, openSample } from "./issue-viewer";

async function download(v: Locator, action: string, path: string) {
  const [d] = await Promise.all([
    v.page().waitForEvent("download"),
    v.locator(`[data-action="${action}"]`).click(),
  ]);
  await d.saveAs(path);
  return path;
}
async function reopen(v: Locator, path: string) {
  await v.page().reload();
  await v.locator("#file-picker").setInputFiles(path);
  await v.locator(".sidebar-tabs [role=tab]").last().click();
}
test("watermark stays filterable and exports as watermark #2267", async ({ page }, info) => {
  const v = await openSample(page);
  await v.locator("[data-action=add-watermark]").click();
  await expect(v.locator("[data-action=undo]")).toBeEnabled();
  await reopen(v, await download(v, "save-pdf", info.outputPath("wm.pdf")));
  await expect(v.locator(".review-type-badge")).toHaveText("Watermark");
  const xml = await readFile(await download(v, "export-xfdf", info.outputPath("wm.xfdf")), "utf8");
  expect(xml).toContain("<watermark ");
  await v.locator("[data-filter=type]").selectOption("watermark");
  await expect(v.locator(".review-item")).toHaveCount(1);
  await evidence(page, 2267);
});
