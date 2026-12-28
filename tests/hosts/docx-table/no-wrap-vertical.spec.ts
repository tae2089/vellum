import { expect, test } from "@playwright/test";
import { table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a vertical noWrap cell keeps one column and grows its row #3445", async ({
  page: p,
}) => {
  const text = "가나다라마바사 ".repeat(5).trim();
  const row = `<w:tr><w:trPr><w:trHeight w:val="600"/></w:trPr><w:tc><w:tcPr><w:noWrap/><w:textDirection w:val="tbRl"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const canvas = await openDocx(p, table(row, "", [600]));
  const dark = async (y: number) =>
    (await countColors(canvas, { x: 56, y, width: 26, height: 100 })).dark;
  await expect.poll(() => dark(56)).toBeGreaterThan(20);
  // Far below the 30pt minimum height of the row.
  expect(await dark(180)).toBeGreaterThan(20);
});
