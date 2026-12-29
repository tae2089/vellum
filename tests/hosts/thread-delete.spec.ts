import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { button, comments, evidence, openFile, save, thread } from "./edit-fixture";

test("deleted PDF threads stay deleted after undo, redo and reopen #2353", async ({
  page: p,
}, info) => {
  const file = await thread(p, info);
  await openFile(p, file);
  await comments(p);
  const replies = p.locator(".review-reply");
  await expect(replies).toHaveCount(1);
  await p.locator("[data-action=jump-annotation]").click();
  await annotate(p);
  await button(p, "Delete Annotation").click();
  await expect(p.locator(".review-empty")).toBeVisible();
  await button(p, "Undo").click();
  await expect(replies).toHaveCount(1);
  await button(p, "Redo").click();
  await expect(p.locator(".review-empty")).toBeVisible();
  await openFile(p, await save(p, info, "deleted.pdf"));
  await comments(p);
  await expect(p.locator(".review-empty")).toBeVisible();
  await expect(p.locator(".review-item")).toHaveCount(0);
  await evidence(p, 2353);
});
