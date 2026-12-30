import { expect, test } from "@playwright/test";

test("email search highlights an intact emoji grapheme at a soft wrap #4101", async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const family = "👩‍👩‍👧‍👦";
  const accentLine = `${"i".repeat(73)}e\u0301`;
  const emojiLine = `${"i".repeat(72)}${family}`;
  const mail = `Subject: Grapheme wrap test\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${accentLine} accent\r\n${emojiLine} family`;
  await viewer.locator("#file-picker").setInputFiles({
    name: "unicode-wrap.eml",
    mimeType: "message/rfc822",
    buffer: Buffer.from(mail),
  });
  const layer = viewer.locator(".text-layer").first();
  await expect(layer.getByText(accentLine, { exact: true })).toBeAttached();
  await expect(layer.getByText(emojiLine, { exact: true })).toBeAttached();
  await viewer.locator('[data-action="toggle-search"]').click();
  await viewer.locator(".search-input").fill(family);
  await viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(viewer.locator(".search-count")).toHaveText("1 / 1");
  await expect(viewer.locator(".search-hit.active")).toHaveCount(1);
});
