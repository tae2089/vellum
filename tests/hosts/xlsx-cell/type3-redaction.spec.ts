import { expect, test } from "@playwright/test";
import { button, openFile, sample } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("#2538 redacting a Type 3 page says its text became an image", async ({ page: p }, info) => {
  await openFile(p, sample);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("다람쥐");
  await p.locator(".search-input").press("Enter");
  await expect(p.getByText("1 / 1")).toBeVisible();
  await button(p, "Redact Matches").click();
  const confirm = p.getByRole("dialog").getByRole("button").last();
  if (await confirm.isVisible()) await confirm.click();
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await banner.getByRole("button", { name: "Show details" }).click();
  await expect(banner).toContainText("searched, selected or copied");
  await captureSheet(p, info, 2538);
});
