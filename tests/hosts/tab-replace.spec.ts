import { expect, type Page, test } from "@playwright/test";
import { button, evidence, form, nameField, openFile, sample, save } from "./edit-fixture";

async function cycle(p: Page) {
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await p.locator(".tab-bar [role=tab]").first().click();
  await expect(nameField(p)).toHaveValue("Pending");
}
test("restoring a tab preserves the download boundary #2354", async ({ page: p }, info) => {
  await openFile(p, form, true);
  await nameField(p).fill("Pending");
  await p.locator('[data-field-name="agree_terms"]').check();
  await cycle(p);
  const replace = () => p.locator("#file-picker").setInputFiles(sample);
  await replace();
  await expect(p.locator("dialog[open]")).toBeVisible();
  await evidence(p, 2354);
  await button(p, "Cancel").click();
  await expect(nameField(p)).toHaveValue("Pending");
  await save(p, info, "pending.pdf");
  await cycle(p);
  await replace();
  await expect(button(p, "Page 2")).toBeVisible();
});
