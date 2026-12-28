import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2629 DOCX nested field values stay out of the text", async ({ page: p }, info) => {
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const instr = (text: string) =>
    `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
  const t = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const inner = `${fld("begin")}${instr(" PAGE ")}${fld("separate")}${t("1")}${fld("end")}`;
  await openTable(
    p,
    `<w:p>${fld("begin")}${instr(" IF ")}${inner}${instr(' = 1 "first" "other" ')}${fld("separate")}${t("firstresult")}${fld("end")}</w:p>`,
  );
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toHaveText("firstresult");
  await captureTable(p, info, 2629);
});
