import { expect, type Page } from "@playwright/test";

export async function copySelection(page: Page): Promise<string> {
  const context = page.context();
  if (
    context.browser()?.browserType().name() !== "chromium" ||
    !(await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/")))
  ) {
    throw new Error("Selection copy requires headless Chromium.");
  }
  await page.bringToFront();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });
  // Two consecutive drags can select the same word. Require a fresh clipboard write.
  const marker = await page.evaluate(async () => {
    const value = crypto.randomUUID();
    await navigator.clipboard.writeText(value);
    return value;
  });
  await page.keyboard.press("ControlOrMeta+c");
  let copied = marker;
  await expect
    .poll(async () => {
      copied = await page.evaluate(() => navigator.clipboard.readText());
      return copied !== marker;
    })
    .toBe(true);
  return copied;
}
