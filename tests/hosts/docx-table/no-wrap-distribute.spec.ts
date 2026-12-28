import { expect, test } from "@playwright/test";
import { cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a distributed noWrap cell keeps its column #3445", async ({ page: p }) => {
  const total = `<w:tc><w:tcPr><w:noWrap/></w:tcPr><w:p><w:pPr><w:jc w:val="distribute"/></w:pPr><w:r><w:t>합계</w:t></w:r></w:p></w:tc>`;
  // The second cell is filled: its fill shows where the 75pt first column ends.
  const row = `<w:tr>${total}${cell("", '<w:shd w:fill="FF0000"/>')}</w:tr>`;
  const canvas = await openDocx(p, table(row, "", [1500, 3000]));
  const red = async (x: number) =>
    (await countColors(canvas, { x, y: 56, width: 8, height: 10 })).red;
  await expect.poll(() => red(140)).toBeGreaterThan(30);
  expect(await red(270)).toBeGreaterThan(30);
});
