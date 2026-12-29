import { expect, test } from "@playwright/test";
import { button, comments, openFile, thread } from "./edit-fixture";

test("open tabs keep separate unsubmitted replies for identical documents #2377", async ({
  page: p,
}, info) => {
  const file = await thread(p, info);
  await openFile(p, file, true);
  await comments(p);
  const draft = p.locator(".reply-input");
  const tabs = p.locator(".tab-bar [role=tab]");
  await draft.fill("First tab draft");
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await p.locator("#file-picker").setInputFiles(file);
  await expect(button(p, "Page 1")).toBeVisible();
  await comments(p);
  await expect(draft).toHaveValue("");
  await draft.fill("Second tab draft");
  await tabs.first().click();
  await expect(draft).toHaveValue("First tab draft");
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2377.png` });
  }
  await button(p, "Reply").click();
  await expect(p.locator(".review-reply")).toContainText(["Child QA", "First tab draft"]);
  await expect(draft).toHaveValue("");
  await tabs.last().click();
  await expect(draft).toHaveValue("Second tab draft");
  await expect(p.locator(".review-reply")).toHaveCount(1);
  await tabs.first().click();
  await expect(p.locator(".review-reply")).toHaveCount(2);
  await expect(draft).toHaveValue("");
  await tabs.last().click();
  await expect(draft).toHaveValue("Second tab draft");
  await p.locator("#file-picker").setInputFiles(file);
  await expect(draft).toHaveCount(0);
  await comments(p);
  await expect(draft).toHaveValue("");
  await tabs.first().click();
  await expect(p.locator(".review-reply")).toHaveCount(2);
  await tabs.last().click();
  await expect(p.locator(".review-reply")).toHaveCount(1);
  await expect(draft).toHaveValue("");
});
