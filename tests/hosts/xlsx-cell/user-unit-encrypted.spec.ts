import { expect, test } from "@playwright/test";
import { encryptedObjectStreamPdf } from "../../../packages/core/tests/xlsx-cell/encrypted-objstm-pdf";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("#3476 /UserUnit inside an encrypted object stream sizes the page", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "units.pdf",
    mimeType: "application/pdf",
    buffer: encryptedObjectStreamPdf("/UserUnit 2"),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const width = () =>
    p
      .locator(".page-slot")
      .first()
      .evaluate((el) => Math.round(el.getBoundingClientRect().width));
  // 500 units at /UserUnit 2.
  await expect.poll(width).toBe(1000);
  await captureSheet(p, info, 3476);
});
