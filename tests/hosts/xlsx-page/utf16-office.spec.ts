import { expect, test } from "@playwright/test";
import { utf16Office, utf16Text } from "../../../packages/core/tests/xlsx-page/utf16-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("BOM-marked DOCX, PPTX and XLSX display Korean text instead of blank content #2469", async ({
  page: p,
}, info) => {
  for (const format of ["docx", "pptx", "xlsx"] as const) {
    await p.goto("/");
    const picker = p.locator("#file-picker");
    await picker.setInputFiles({
      name: `unicode.${format}`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(utf16Office(format)),
    });
    await expect(
      p.locator(".text-layer span").filter({ hasText: utf16Text }).first(),
    ).toBeAttached();
  }
  await captureSheet(p, info, 2469);
});
