import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { evidence, openSample } from "./issue-viewer";

test("cancel, save and discard before replacing a file #2261", async ({ page }) => {
  const v = await openSample(page, "acroform-sample");
  const input = v.locator("[data-field-name=applicant_name]");
  const open = () => v.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pdf");
  await input.fill("Draft 226");
  await input.press("Tab");
  await annotate(v);
  await v.locator("button[data-tool=note]").click();
  await v.locator('.annotation-layer[data-page="0"]').click({ position: { x: 160, y: 320 } });
  await expect(v.locator("[data-action=undo]")).toBeEnabled();
  await open();
  const dialog = v.locator("dialog[data-action=confirm-dialog]");
  await expect(dialog).toBeVisible();
  await evidence(page, 2261);
  await dialog.locator("[data-action=cancel]").click();
  await expect(input).toHaveValue("Draft 226");
  await expect(v.locator("[data-action=undo]")).toBeEnabled();
  await open();
  await Promise.all([page.waitForEvent("download"), dialog.locator("[data-action=apply]").click()]);
  await input.fill("New edit");
  await input.press("Tab");
  await expect
    .poll(() =>
      v.evaluate(
        (el) =>
          (el as import("../../packages/ui/src/viewer.js").VellumViewerElement)
            .getEngine()
            .getPendingEdits() === null,
      ),
    )
    .toBe(true);
  await open();
  await dialog.locator("[data-action=confirm]").click();
  await expect(input).toHaveCount(0);
  await expect(v.locator(".text-layer").first()).toContainText("Vellum 한글");
});
