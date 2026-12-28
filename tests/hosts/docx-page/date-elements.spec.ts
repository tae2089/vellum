import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2480 DOCX date and page number elements are shown", async ({ page: p }, info) => {
  const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
  await openTable(
    p,
    `<w:p><w:r>${text("year ")}<w:yearLong/>${text(" page ")}<w:pgNum/></w:r></w:p>`,
  );
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toHaveText(
    `year ${new Date().getFullYear()} page 1`,
  );
  await captureTable(p, info, 2480);
});
