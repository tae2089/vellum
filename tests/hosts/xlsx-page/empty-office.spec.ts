import { expect, test } from "@playwright/test";
import { documentWarnings } from "../../../packages/core/src/document-warnings.js";
import { emptyOffice } from "../../../packages/core/tests/xlsx-page/empty-office-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("empty slide decks and entirely hidden workbooks explain why Print is disabled #2953", async ({
  page: p,
}, info) => {
  for (const format of ["pptx", "xlsx"] as const) {
    await p.goto("/");
    const picker = p.locator("#file-picker");
    await picker.setInputFiles({
      name: `empty.${format}`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(emptyOffice(format)),
    });
    await p.getByRole("button", { name: "Show details" }).click({ timeout: 7000 });
    await expect(p.getByText(documentWarnings.officeNoVisiblePages, { exact: true })).toBeVisible();
    await expect(p.getByRole("button", { name: "Print", exact: true })).toBeDisabled();
  }
  await captureSheet(p, info, 2953);
});
