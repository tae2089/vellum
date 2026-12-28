import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";
import { openDocxParts, readTextPaint, recordTextPaint } from "./paint-fixture";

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

test("DOCX selects hAnsi from a paragraph style and document defaults #3721", async ({ page }) => {
  const style = '<w:pPr><w:pStyle w:val="Wide"/></w:pPr>';
  const body = `<w:p>${style}<w:r><w:t>ABC éé</w:t></w:r></w:p><w:p><w:r><w:t>XYZ ññ</w:t></w:r></w:p>`;
  const styles =
    '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Georgia"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Wide"><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>';
  await recordTextPaint(page);
  await openDocxParts(page, body, { "word/styles.xml": styles });
  const paint = await readTextPaint(page);
  expect(paint.find(({ text }) => text.trim() === "éé")?.font).toContain("Arial");
  expect(paint.find(({ text }) => text.trim() === "XYZ")?.font).toContain("Courier New");
  expect(paint.find(({ text }) => text.trim() === "ññ")?.font).toContain("Georgia");
});
