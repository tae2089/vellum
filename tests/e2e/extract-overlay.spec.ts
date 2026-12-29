import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

test("extract preserves unsaved rectangles without changing history #2263", async ({
  page,
}, info) => {
  const v = await openSample(page);
  await annotate(v);
  await v.locator("button[data-tool=rectangle]").click();
  const layer = v.locator('.annotation-layer[data-page="0"]');
  await layer.dragTo(layer, {
    sourcePosition: { x: 130, y: 220 },
    targetPosition: { x: 270, y: 315 },
  });
  await expect(v.locator(".annot-rect")).toHaveCount(1);
  const thumb = v.locator('[data-thumb-page="0"]');
  await thumb.hover();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    thumb.locator("[data-page-action=extract]").click(),
  ]);
  const path = info.outputPath("extracted.pdf");
  await download.saveAs(path);
  await expect(v.locator("[data-action=undo]")).toBeEnabled();
  await page.reload();
  const copy = page.locator("vellum-viewer");
  await copy.locator("#file-picker").setInputFiles(path);
  await expect(copy.locator(".annot-rect")).toHaveCount(1);
  await expect(copy.locator(".page-slot")).toHaveCount(1);
  await evidence(page, 2263);
});
