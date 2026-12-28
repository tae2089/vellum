import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2508 DOCX Wingdings bullet F0B7 is shown", async ({ page: p }, info) => {
  const sym = (font: string, code: string) =>
    `<w:r><w:sym w:font="${font}" w:char="${code}"/></w:r>`;
  // Webdings F06E is a disc in the font itself (#3468).
  await openTable(p, `<w:p>${sym("Wingdings", "F0B7")}${sym("Webdings", "F06E")}</w:p>`);
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toHaveText("•●");
  await captureTable(p, info, 2508);
});
