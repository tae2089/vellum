import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { button, comments, evidence, form, openFile, save, thread } from "./edit-fixture";

test("merge exposes editable threads before reopening and retains prior undo #2356", async ({
  page: p,
}, info) => {
  const file = await thread(p, info);
  await openFile(p, form);
  await annotate(p);
  await button(p, "Note").click();
  await p.locator(".note-input").fill("Local");
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 120, y: 320 } });
  await expect(p.locator(".annot-item")).toHaveCount(1);
  await p.locator("#merge-picker").setInputFiles(file);
  await expect(button(p, "Page 2")).toBeVisible();
  await comments(p);
  await expect(p.locator(".review-item")).toHaveCount(2);
  await expect(p.locator(".review-reply")).toContainText("Child QA");
  await annotate(p);
  await button(p, "Undo").click();
  await expect(p.locator(".review-item")).toHaveCount(1);
  await expect(button(p, "Undo")).toBeDisabled();
  await button(p, "Note Page 2").click();
  await expect(button(p, "Edit annotation")).toBeEnabled();
  await evidence(p, 2356);
  await openFile(p, await save(p, info, "merged.pdf"));
  await comments(p);
  await expect(button(p, "Note Page 2")).toBeVisible();
  await expect(p.locator(".review-reply")).toContainText("Child QA");
});
