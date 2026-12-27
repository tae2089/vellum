import { expect, test } from "@playwright/test";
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
