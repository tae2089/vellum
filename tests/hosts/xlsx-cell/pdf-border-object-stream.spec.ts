import { expect, test } from "@playwright/test";
import { encryptedObjectStreamPdf } from "../../../packages/core/tests/xlsx-cell/encrypted-objstm-pdf";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const square =
  "<< /Type /Annot /Subtype /Square /Rect [100 350 400 500] /C [1 0 0] /BS << /W 9 >> >>";

test("#3475 the /BS width of a large file's object stream is kept", async ({ page: p }, info) => {
  await p.goto("/");
  const buffer = encryptedObjectStreamPdf("", [square], {
    encrypt: false,
    padBytes: 17 * 1024 * 1024,
  });
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "large.pdf", mimeType: "application/pdf", buffer });
  await expect(button(p, "Page 1")).toBeVisible({ timeout: 30000 });
  const width = () =>
    p
      .locator(".annot-rect")
      .first()
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).borderTopWidth));
  await expect(p.locator(".annot-rect").first()).toBeVisible();
  await captureSheet(p, info, 3475);
  // 9pt at 100% zoom; the default width was 2.
  await expect.poll(width).toBeGreaterThan(7);
});
