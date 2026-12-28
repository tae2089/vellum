import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";

test("#2743 DOCX page fields in the body are computed", async ({ page: p }, info) => {
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const field = (instr: string) =>
    `${fld("begin")}<w:r><w:instrText> ${instr} </w:instrText></w:r>${fld("separate")}<w:r><w:t>9</w:t></w:r>${fld("end")}`;
  const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const line = `${text("now ")}${field("PAGE")}${text(" all ")}${field("NUMPAGES")}`;
  const simple = '<w:fldSimple w:instr="PAGE"><w:r><w:t>9</w:t></w:r></w:fldSimple>';
  await openTable(
    p,
    `<w:p>${line}</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${line}</w:p><w:p>${text("simple ")}${simple}</w:p>`,
  );
  const layer = (page: number) => p.locator(`.page-slot[data-page="${page}"] .text-layer`);
  await expect(layer(0)).toHaveText("now 1 all 2");
  await button(p, "Page 2").click();
  await expect(layer(1)).toContainText("now 2 all 2");
  await expect(layer(1)).toContainText("simple 2");
  await captureTable(p, info, 2743);
});
