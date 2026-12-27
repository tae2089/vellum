import { expect, test } from "@playwright/test";
import { button, evidence, form, nameField, openFile, sample } from "./edit-fixture";

test("tab close guards live and inactive changes #2355", async ({ page: p }, info) => {
  await openFile(p, sample, true);
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await p.locator("#file-picker").setInputFiles(form);
  await nameField(p).fill("Do not lose");
  await nameField(p).press("Tab");
  const close = button(p, "Close Document 2");
  const dialog = p.locator("dialog[open]");
  await close.click();
  await expect(dialog).toBeVisible();
  await evidence(p, 2355);
  await button(p, "Cancel").click();
  await expect(nameField(p)).toHaveValue("Do not lose");
  await p.locator(".tab-bar [role=tab]").first().click();
  await expect(button(p, "Page 2")).toBeVisible();
  await close.click();
  await dialog.locator("[data-action=apply]").click();
  await expect(nameField(p)).toHaveValue("Do not lose");
  await close.click();
  const download = p.waitForEvent("download");
  await dialog.locator("[data-action=apply]").click();
  const file = info.outputPath("saved.pdf");
  await (await download).saveAs(file);
  await expect(close).toBeVisible();
  await close.click();
  await expect(close).toHaveCount(0);
  await openFile(p, file);
  await expect(nameField(p)).toHaveValue("Do not lose");
});

for (const changed of [false, true]) {
  test(`split close saves each distinct revision once (secondary edit: ${changed}) #2368`, async ({
    page: p,
  }, info) => {
    await openFile(p, sample, true);
    await button(p, "+ Tab").click();
    await expect(p.locator(".empty-state")).toBeVisible();
    await p.locator("#file-picker").setInputFiles(form);
    await nameField(p).fill("Shared");
    const check = p.locator('[data-field-name="agree_terms"]');
    await check.check();
    await button(p, "Split View").click();
    await expect(nameField(p)).toHaveCount(2);
    await expect(nameField(p).last()).toHaveValue("Shared");
    await expect(check.last()).toBeChecked();
    if (changed) {
      await nameField(p).last().fill("Newer");
      await nameField(p).last().press("Tab");
    }
    const close = button(p, "Close Document 2");
    const dialog = p.locator("dialog[open]");
    async function saveCopy(label: string, filename: string) {
      await close.click();
      const apply = dialog.locator("[data-action=apply]");
      await expect(apply).toHaveText(label);
      if (changed && filename === "primary.pdf") {
        await expect(dialog).toContainText("Both panes");
        await evidence(p, 2368);
      }
      const download = p.waitForEvent("download");
      await apply.click();
      const file = info.outputPath(filename);
      await (await download).saveAs(file);
      return file;
    }
    const primary = await saveCopy(changed ? "Save PDF (Primary)" : "Save PDF", "primary.pdf");
    const secondary = changed ? await saveCopy("Save PDF (Secondary)", "secondary.pdf") : null;
    await close.click();
    await expect(close).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await openFile(p, primary);
    await expect(nameField(p)).toHaveValue("Shared");
    await expect(check).toBeChecked();
    if (secondary) {
      await openFile(p, secondary);
      await expect(nameField(p)).toHaveValue("Newer");
      await expect(check).toBeChecked();
    }
  });
}
