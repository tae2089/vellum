import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2709 DOCX EQ and MACROBUTTON fields are shown", async ({ page: p }, info) => {
  const field = (instr: string) =>
    `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  await openTable(p, `${field("MACROBUTTON NoMacro [Click here]")}${field("EQ \\f(1,2)")}`);
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("[Click here]");
  await expect(text).toContainText("1/2");
  await captureTable(p, info, 2709);
});
