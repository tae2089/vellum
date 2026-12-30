import { expect, test } from "@playwright/test";

test("email search highlights a single-space phrase across a soft wrap #4092", async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "wrapped.eml",
    mimeType: "message/rfc822",
    buffer: Buffer.from(
      `Subject: Email wrap test\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${"x".repeat(70)}abcd efgh\r\nNext line`,
    ),
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("efgh");
  await viewer.locator('[data-action="toggle-search"]').click();
  await viewer.locator(".search-input").fill("abcd efgh");
  await viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(viewer.locator(".search-count")).toHaveText("1 / 1");
  await expect(viewer.locator(".search-hit.active")).toHaveCount(2);
});
