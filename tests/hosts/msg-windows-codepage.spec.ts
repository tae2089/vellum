import { expect, test } from "@playwright/test";
import {
  buildAnsiCodepageMsg,
  WINDOWS_MSG_CODEPAGE_FIXTURES,
} from "../../packages/core/tests/helpers/synthetic-msg";

for (const { codepage, ansiText, expected } of WINDOWS_MSG_CODEPAGE_FIXTURES) {
  test(`renders Windows-${codepage} ANSI strings from an MSG #4128`, async ({ page }) => {
    await page.goto("/");
    await page.locator("#file-picker").setInputFiles({
      name: "legacy-message.msg",
      mimeType: "application/vnd.ms-outlook",
      buffer: Buffer.from(buildAnsiCodepageMsg([[0x3fde0003, codepage]], ansiText)),
    });
    const textLayer = page.locator(".text-layer").first();
    await expect(textLayer).toContainText(expected);
    await expect(textLayer).toContainText("Юникод 한글");
    await expect(page.locator(".viewport canvas").first()).toBeVisible();
  });
}
