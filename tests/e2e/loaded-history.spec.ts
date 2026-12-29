import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

test("imported annotations are the undo baseline #2264", async ({ page }, info) => {
  const v = await openSample(page);
  const add = async (x: number) => {
    await annotate(v);
    await v.locator("button[data-tool=note]").click();
    await v.locator('.annotation-layer[data-page="0"]').click({ position: { x, y: 220 } });
  };
  await add(130);
  await expect(v.locator(".annot-item")).toHaveCount(1);
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    v.locator("[data-action=save-pdf]").click(),
  ]);
  const path = info.outputPath("saved.pdf");
  await file.saveAs(path);
  await page.reload();
  await v.locator("#file-picker").setInputFiles(path);
  await annotate(v);
  const undo = v.locator("[data-action=undo]");
  await expect(v.locator(".annot-item")).toHaveCount(1);
  await expect(undo).toBeDisabled();
  await add(255);
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(v.locator(".annot-item")).toHaveCount(1);
  await expect(undo).toBeDisabled();
  await expect(v.locator("[data-action=redo]")).toBeEnabled();
  await evidence(page, 2264);
});
