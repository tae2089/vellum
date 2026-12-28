import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a row exception aligns only its row #3436", async ({ page: p }) => {
  const row = (ex = "") =>
    `<w:tr>${ex ? `<w:tblPrEx>${ex}</w:tblPrEx>` : ""}<w:tc><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr><w:p/></w:tc></w:tr>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${row()}${row('<w:jc w:val="right"/>')}</w:tbl>`,
  );
  const red = async (x: number, y: number) =>
    (await countColors(canvas, { x, y, width: 40, height: 8 })).red;
  await expect.poll(() => red(60, 56)).toBeGreaterThan(100);
  // The second row stands at the right margin, not under the first.
  expect(await red(480, 74)).toBeGreaterThan(100);
  expect(await red(60, 74)).toBe(0);
});
