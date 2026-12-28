import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a table style indents and underlines its cells #3434", async ({ page: p }) => {
  const style = `<w:style w:type="table" w:styleId="T"><w:pPr><w:ind w:left="1440"/></w:pPr><w:rPr><w:u w:val="single"/><w:caps/></w:rPr></w:style>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>mmmm</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    style,
  );
  const dark = async (x: number) =>
    (await countColors(canvas, { x, y: 55, width: 30, height: 15 })).dark;
  // The text starts 72pt into the cell, so its first 30pt stay empty.
  await expect.poll(() => dark(132)).toBeGreaterThan(20);
  expect(await dark(62)).toBe(0);
});
