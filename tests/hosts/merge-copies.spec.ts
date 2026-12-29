import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { button, comments, evidence, openFile, save, thread } from "./edit-fixture";

test("self-merge keeps both threads independently editable #2357", async ({ page: p }, info) => {
  const file = await thread(p, info);
  await openFile(p, file);
  await p.locator("#merge-picker").setInputFiles(file);
  await expect(button(p, "Page 2")).toBeVisible();
  await comments(p);
  const cards = p.locator(".review-item");
  async function verifyThreads() {
    await expect(cards).toHaveCount(2);
    for (const i of [0, 1])
      await expect(cards.nth(i).locator(".review-reply")).toHaveText([/Child QA/]);
  }
  await verifyThreads();
  await openFile(p, await save(p, info, "double.pdf"));
  await comments(p);
  await verifyThreads();
  await button(p, "Note Page 2").click();
  const status = p.locator("[data-action=set-status]");
  await status.nth(1).selectOption("rejected");
  await annotate(p);
  await button(p, "Edit annotation").click();
  await p.locator("dialog textarea").fill("Edited 2");
  await button(p, "Apply changes").click();
  const verifyEdits = async () => {
    await expect(p.locator(".review-preview")).toHaveText(["Root QA", "Edited 2"]);
    await expect(status.first()).toHaveValue("accepted");
    await expect(status.last()).toHaveValue("rejected");
  };
  await verifyEdits();
  await openFile(p, await save(p, info, "twice.pdf"));
  await comments(p);
  await verifyThreads();
  await verifyEdits();
  await evidence(p, 2357);
});
