import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test("DOCX a table style indents list paragraphs too #3712", async ({ page: p }) => {
  const numbering = `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>MMMM</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    '<w:style w:type="table" w:styleId="T"><w:pPr><w:ind w:left="1440"/></w:pPr></w:style>',
    [{ name: "word/numbering.xml", data: new TextEncoder().encode(numbering) }],
  );
  const dark = async (x: number) =>
    (await countColors(canvas, { x, y: 55, width: 30, height: 15 })).dark;
  // 72pt into the cell, not at its edge.
  await expect.poll(() => dark(132)).toBeGreaterThan(20);
  expect(await dark(62)).toBe(0);
});
