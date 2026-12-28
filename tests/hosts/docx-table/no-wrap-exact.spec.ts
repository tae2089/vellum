import { expect, test } from "@playwright/test";
import { table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX noWrap text stays whole in an exactly tall fixed row #3445", async ({ page: p }) => {
  const text = "가나다라마바사 ".repeat(5).trim();
  const row = `<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:noWrap/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const canvas = await openDocx(p, table(row, '<w:tblLayout w:type="fixed"/>', [1500]));
  const dark = async (x: number) =>
    (await countColors(canvas, { x, y: 56, width: 60, height: 14 })).dark;
  await expect.poll(() => dark(62)).toBeGreaterThan(10);
  // Past the 75pt cell, where the rest of the one line runs.
  expect(await dark(200)).toBeGreaterThan(10);
});
