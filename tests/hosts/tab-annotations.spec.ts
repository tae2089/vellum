import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { button, comments, evidence, nameField, openFile, save, thread } from "./edit-fixture";

for (const action of ["edit", "delete", "status"]) {
  test(`workspace keeps imported note ${action} after switching and saving #2358`, async ({
    page: p,
  }, info) => {
    const file = await thread(p, info);
    await openFile(p, file, true);
    await comments(p);
    const status = p.locator("[data-action=set-status]");
    await expect(status).toHaveValue("accepted");
    if (action === "status") await status.selectOption("completed");
    else {
      await button(p, "Note Page 1").click();
      if (action === "delete") await button(p, "Delete Annotation").click();
      else {
        await annotate(p);
        await button(p, "Edit annotation").click();
        await p.locator("dialog textarea").fill("Changed before switch");
        await button(p, "Apply changes").click();
      }
    }
    async function verify() {
      if (action === "delete") {
        await expect(p.locator(".review-empty")).toBeVisible();
        return;
      }
      await expect(p.locator(".review-preview")).toHaveText(
        action === "edit" ? "Changed before switch" : "Root QA",
      );
      await expect(status).toHaveValue(action === "status" ? "completed" : "accepted");
      await expect(p.locator(".review-reply")).toContainText("Child QA");
    }
    await verify();
    await button(p, "+ Tab").click();
    await expect(p.locator(".empty-state")).toBeVisible();
    await p.locator(".tab-bar [role=tab]").first().click();
    await expect(nameField(p)).toBeVisible();
    await verify();
    if (action === "edit") await evidence(p, 2358);
    await openFile(p, await save(p, info, "restored.pdf"));
    await comments(p);
    await verify();
  });
}

test("undo after mixed form and status edits preserves imported thread #2367", async ({
  page: p,
}, info) => {
  await openFile(p, await thread(p, info), true);
  await nameField(p).fill("form-edit");
  const check = p.locator('[data-field-name="agree_terms"]');
  await check.check();
  await comments(p);
  const status = p.locator("[data-action=set-status]");
  await status.selectOption("rejected");
  await expect(status).toHaveValue("rejected");
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await p.locator(".tab-bar [role=tab]").first().click();
  await expect(status).toHaveValue("rejected");
  await annotate(p);
  await button(p, "Undo").click();
  async function verify() {
    await expect(status).toHaveValue("accepted");
    await expect(p.locator(".review-preview")).toHaveText("Root QA");
    await expect(p.locator(".review-reply")).toContainText("Child QA");
    await expect(nameField(p)).toHaveValue("form-edit");
    await expect(check).toBeChecked();
    await annotate(p);
    await expect(button(p, "Undo")).toBeDisabled();
  }
  await verify();
  await button(p, "Redo").click();
  await expect(status).toHaveValue("rejected");
  await button(p, "Undo").click();
  await verify();
  await openFile(p, await save(p, info, "undone.pdf"));
  await comments(p);
  await verify();
  await evidence(p, 2367);
});

for (const formEdit of [false, true]) {
  test(`undo preserves reply before status after tab switch (form: ${formEdit}) #2374`, async ({
    page: p,
  }, info) => {
    await openFile(p, await thread(p, info), true);
    if (formEdit) await p.locator('[data-field-name="agree_terms"]').check();
    await comments(p);
    const status = p.locator("[data-action=set-status]");
    const replies = p.locator(".review-reply");
    await expect(status).toHaveValue("accepted");
    await p.locator(".reply-input").fill("QA Second");
    await button(p, "Reply").click();
    await expect(replies).toHaveCount(2);
    await status.selectOption("completed");
    await expect(status).toHaveValue("completed");
    await button(p, "+ Tab").click();
    await expect(p.locator(".empty-state")).toBeVisible();
    await p.locator(".tab-bar [role=tab]").first().click();
    await expect(status).toHaveValue("completed");
    await expect(replies).toHaveCount(2);
    await annotate(p);
    await button(p, "Undo").click();
    await expect(status).toHaveValue("accepted");
    await expect(replies).toContainText(["Child QA", "QA Second"]);
    if (formEdit) await evidence(p, 2374);
    await button(p, "Undo").click();
    await expect(replies).toHaveCount(1);
    await button(p, "Redo").click();
    await expect(replies).toHaveCount(2);
    await openFile(p, await save(p, info, "status-undone.pdf"));
    await comments(p);
    await expect(status).toHaveValue("accepted");
    await expect(replies).toContainText(["Child QA", "QA Second"]);
    if (formEdit) await expect(p.locator('[data-field-name="agree_terms"]')).toBeChecked();
  });
}
