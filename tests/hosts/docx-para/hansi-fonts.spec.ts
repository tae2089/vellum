import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX paints extended Latin with hAnsi and leaves ASCII and Hangul in their own fonts #3450", async ({
  page,
}) => {
  const body =
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Georgia" w:eastAsia="Arial"/><w:sz w:val="48"/></w:rPr><w:t>ABC éé 한글</w:t></w:r></w:p>';
  await recordTextPaint(page);
  await openTable(page, body);
  const paint = await readTextPaint(page);
  expect(paint.find(({ text }) => text.trim() === "ABC")?.font).toContain("Courier New");
  expect(paint.find(({ text }) => text.trim() === "éé")?.font).toContain("Georgia");
  expect(paint.find(({ text }) => text.trim() === "한글")?.font).toContain("Arial");
});
