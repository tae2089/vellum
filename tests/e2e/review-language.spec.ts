import { expect, test } from "@playwright/test";
import { evidence, openSample } from "./issue-viewer";

test("Korean review labels retain filter values #2260", async ({ page }) => {
  const v = await openSample(page, "acroform-sample", "/?diagnostics=1");
  await v.locator("button[data-tool=note]").click();
  await v.locator(".note-input").fill("검토");
  await v.locator('.annotation-layer[data-page="0"]').click({ position: { x: 158, y: 330 } });
  await v.locator(".sidebar-tabs [role=tab]").last().click();
  await v.locator("[data-filter=type]").selectOption("note");
  await expect(v.locator(".review-type-badge")).toHaveText("메모");
  await expect(v.locator("[data-action=set-status]")).toHaveAccessibleName("상태");
  await expect(v.locator("[data-filter=type] option[value=freeText]")).toHaveText("텍스트");
  await expect(v.getByText("전체 1페이지 중 1페이지", { exact: true })).toHaveCount(1);
  await evidence(page, 2260);
});
