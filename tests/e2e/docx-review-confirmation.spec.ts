import { expect, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumDocxReviewBarElement } from "../../packages/ui/src/components/docx-review-bar.js";
import { loadDemoComponents } from "./load-demo-components";

async function mountReviewBar(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-docx-review-bar");
  const events = await page.evaluateHandle((language) => {
    const bar = document.createElement("vellum-docx-review-bar") as VellumDocxReviewBarElement;
    bar.locale = language;
    bar.documentId = "first";
    bar.style.cssText = "width:min(620px, 95%);margin:32px auto";
    bar.changes = [
      {
        id: "c1",
        type: "insert",
        author: "Reviewer A",
        date: "2026-01-01",
        text: language === "ko" ? "검토 일정" : "Review schedule",
        status: "pending",
      },
      {
        id: "c2",
        type: "delete",
        author: "Reviewer B",
        date: "2026-01-02",
        text: language === "ko" ? "임시 메모" : "Temporary note",
        status: "pending",
      },
    ];
    const received: { type: string; detail: unknown }[] = [];
    for (const name of ["vellum-accept-all", "vellum-reject-all", "vellum-change-decision"]) {
      bar.addEventListener(name, (e) => {
        received.push({ type: e.type, detail: (e as CustomEvent).detail });
      });
    }
    document.body.replaceChildren(bar);
    return received;
  }, locale);
  const bar = page.locator("vellum-docx-review-bar");
  const dialog = bar.locator('dialog[data-action="confirm-dialog"]');
  return { bar, dialog, events, approve: dialog.locator('[data-action="confirm"]') };
}

for (const locale of ["ko", "en"] as const) {
  for (const action of ["accept", "reject"] as const) {
    test(`DOCX ${action} all requires a fresh approval in ${locale} (#1005)`, async ({ page }) => {
      const { bar, dialog, events, approve } = await mountReviewBar(page, locale);
      const ui = getMessages(locale).ui;
      const accept = action === "accept";
      const label = accept ? ui.acceptAllChanges : ui.rejectAllChanges;
      const message = accept
        ? ui.bulkAcceptChangesConfirmMessage
        : ui.bulkRejectChangesConfirmMessage;
      const trigger = bar.locator(`.bulk-actions button.${action}`);
      const draft = bar.locator(".comment-form input");
      await draft.fill("Draft");
      await expect(trigger).toHaveAccessibleName(label);
      await trigger.click();
      await expect(dialog).toHaveAccessibleName(ui.bulkReviewConfirmTitle);
      await expect(dialog.locator("#confirm-message")).toHaveText(message.replace("{count}", "2"));
      await expect(dialog).not.toContainText(
        /Reviewer|검토 일정|임시 메모|Review schedule|Temporary note|Draft/,
      );
      await expect(approve).toHaveAccessibleName(label);
      const cancel = dialog.locator('[data-action="cancel"]');
      await expect(cancel).toBeFocused();
      await cancel.click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(draft).toHaveValue("Draft");
      await expect(bar.locator(".row")).toHaveCount(2);
      expect(await events.jsonValue()).toEqual([]);

      await bar.locator(`.row.insert .actions button.${action}`).click();
      await expect(dialog).toHaveCount(0);
      const individual = { type: "vellum-change-decision", detail: { id: "c1", decision: action } };
      expect(await events.jsonValue()).toEqual([individual]);

      await trigger.click();
      await bar
        .locator(".bulk-actions button.reject")
        .evaluate((el: HTMLButtonElement) => el.click());
      await expect(dialog).toHaveCount(1);
      const oldButton = await approve.elementHandle();
      await approve.click();
      await expect(dialog).toHaveCount(0);
      await oldButton?.evaluate((el) => el.click());
      const bulk = { type: `vellum-${action}-all`, detail: null };
      expect(await events.jsonValue()).toEqual([individual, bulk]);
    });
  }
}

test("DOCX drops stale decisions after replacement or detachment and disables empty lists (#1005)", async ({
  page,
}) => {
  const { bar, dialog, events, approve } = await mountReviewBar(page, "ko");
  const trigger = bar.locator(".bulk-actions button.accept");
  for (const change of ["list", "document", "disconnect"] as const) {
    await trigger.click();
    const oldButton = await approve.elementHandle();
    await bar.evaluate((el, reason) => {
      const host = el as VellumDocxReviewBarElement;
      if (reason === "list") host.changes = [...host.changes];
      if (reason === "document") host.documentId = "second";
      if (reason === "disconnect") {
        host.remove();
        document.body.append(host);
      }
    }, change);
    await expect(dialog).toHaveCount(0);
    await oldButton?.evaluate((el) => el.click());
    expect(await events.jsonValue()).toEqual([]);
  }
  await trigger.click();
  await approve.evaluate((button: HTMLButtonElement) => {
    const host = (button.getRootNode() as ShadowRoot).host as VellumDocxReviewBarElement;
    button.click();
    host.changes[0].text = "Revised";
  });
  await expect(dialog).toHaveCount(0);
  await expect(bar.locator(".row.insert .text-ins")).toHaveText("Revised");
  expect(await events.jsonValue()).toEqual([]);

  await bar.evaluate((el) => {
    (el as VellumDocxReviewBarElement).changes = [];
  });
  await expect(trigger).toBeDisabled();
  await expect(bar.locator(".bulk-actions button.reject")).toBeDisabled();
});
