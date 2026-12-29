import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { button, form, nameField, openFile, save } from "./edit-fixture";

test("form-only tab restore leaves rectangle history at its baseline #2375", async ({
  page: p,
}, info) => {
  await openFile(p, form);
  await annotate(p);
  await button(p, "Rectangle").click();
  const layer = p.locator(".annotation-layer").first();
  await layer.hover({ position: { x: 130, y: 370 } });
  await p.mouse.down();
  await layer.hover({ position: { x: 385, y: 485 } });
  await p.mouse.up();
  const mark = p.locator(".annot-item");
  await expect(mark).toHaveCount(1);
  await openFile(p, await save(p, info, "rectangle.pdf"), true);
  const check = p.locator('[data-field-name="agree_terms"]');
  await check.check();
  await annotate(p);
  const undo = button(p, "Undo");
  await expect(undo).toBeDisabled();
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await p.locator(".tab-bar [role=tab]").first().click();
  await expect(nameField(p)).toBeVisible();
  await expect(check).toBeChecked();
  await expect(mark).toHaveCount(1);
  const restored = await save(p, info, "restored.pdf");
  await expect(undo).toBeDisabled();
  await expect(button(p, "Redo")).toBeDisabled();
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2375.png` });
  }
  const close = button(p, "Close Document 1");
  await close.click();
  await expect(close).toHaveCount(0);
  await expect(p.locator("dialog[open]")).toHaveCount(0);
  await openFile(p, restored);
  await annotate(p);
  await expect(check).toBeChecked();
  await expect(mark).toHaveCount(1);
  await expect(undo).toBeDisabled();
});
