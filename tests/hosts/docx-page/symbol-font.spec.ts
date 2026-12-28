import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2508 DOCX Symbol and Wingdings characters", async ({ page: p }, info) => {
  const sym = (font: string, code: string) =>
    `<w:r><w:sym w:font="${font}" w:char="${code}"/></w:r>`;
  const greek =
    '<w:r><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr><w:t>abm</w:t></w:r>';
  await openTable(
    p,
    `<w:p>${sym("Symbol", "F061")}${sym("Symbol", "F0B1")}${sym("Wingdings", "F04A")}</w:p><w:p>${greek}</w:p>`,
  );
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("α±☺");
  await expect(text).toContainText("αβμ");
  await captureTable(p, info, 2508);
});
