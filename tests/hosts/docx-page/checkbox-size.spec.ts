import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2635 DOCX check box fields keep their size", async ({ page: p }, info) => {
  const box = (size: string) =>
    `<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox>${size}<w:checked/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText>FORMCHECKBOX</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  await openTable(p, `${box('<w:size w:val="72"/>')}${box("<w:sizeAuto/>")}`);
  const [large, auto] = await spans(p);
  expect(large?.height).toBeGreaterThan((auto?.height ?? 0) * 2);
  await captureTable(p, info, 2635);
});
