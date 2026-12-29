import { expect, test } from "@playwright/test";
import { evidence, openSample } from "./issue-viewer";

test("only the blocked zoom direction is disabled at the limits #2270", async ({ page }) => {
  const v = await openSample(page);
  const plus = v.getByRole("button", { name: "Zoom in", exact: true });
  const minus = v.getByRole("button", { name: "Zoom out", exact: true });
  for (let i = 0; i < 3; i++) await minus.click();
  await expect(minus).toBeDisabled();
  await expect(plus).toBeEnabled();
  await expect(v.locator(".viewer-dock")).toContainText("25%");
  for (let i = 0; i < 15; i++) await plus.click();
  await expect(plus).toBeDisabled();
  await expect(minus).toBeEnabled();
  await expect(v.locator(".viewer-dock")).toContainText("400%");
  await evidence(page, 2270);
  await minus.click();
  await expect(plus).toBeEnabled();
});
