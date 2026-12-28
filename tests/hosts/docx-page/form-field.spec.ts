import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2634 DOCX form fields show their value once", async ({ page: p }, info) => {
  const fld = (type: string, data = "") =>
    `<w:r><w:fldChar w:fldCharType="${type}">${data}</w:fldChar></w:r>`;
  const field = (value: string) =>
    `<w:p>${fld("begin", '<w:ffData><w:textInput><w:default w:val="fallback"/></w:textInput></w:ffData>')}<w:r><w:instrText>FORMTEXT</w:instrText></w:r>${fld("separate")}<w:r><w:t>${value}</w:t></w:r>${fld("end")}</w:p>`;
  await openTable(p, `${field("typed")}${field("fallback")}`);
  await expect(p.locator('.page-slot[data-page="0"] .text-layer span')).toHaveText([
    "typed",
    "fallback",
  ]);
  await captureTable(p, info, 2634);
});
