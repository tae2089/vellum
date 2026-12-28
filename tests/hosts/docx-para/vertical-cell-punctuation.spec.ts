import { expect, test } from "@playwright/test";
import { spans } from "../docx-page/float-fixture";
import { cell, openTable, paragraph, table } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX tbRl cell draws vertical punctuation without changing the search text #3429", async ({
  page,
}) => {
  const raw = "甲、「乙」。";
  const row = `<w:tr><w:trPr><w:trHeight w:val="3000"/></w:trPr>${cell(raw, '<w:textDirection w:val="tbRl"/>')}</w:tr>`;
  await recordTextPaint(page);
  await openTable(page, paragraph("Horizontal。") + table(row, "", [1800]));
  const paint = (await readTextPaint(page)).map(({ text }) => text);
  for (const mark of ["︑", "﹁", "﹂", "︒"]) expect(paint).toContain(mark);
  expect(paint).toContain("Horizontal。");
  const source = (await spans(page)).map(({ text }) => text).join("");
  expect(source).toContain(raw);
  expect(source).not.toContain("︒");
});
