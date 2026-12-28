import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a bottom-aligned vertical cell moves its column across #3438", async ({ page: p }) => {
  const canvas = await openDocx(
    p,
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="2000"/></w:trPr><w:tc><w:tcPr><w:textDirection w:val="btLr"/><w:vAlign w:val="bottom"/></w:tcPr><w:p><w:r><w:t>MMMMMM</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  );
  const dark = async (x: number) =>
    (await countColors(canvas, { x, y: 70, width: 26, height: 70 })).dark;
  // The 200pt cell runs from x=54: the column stands at its right end.
  await expect.poll(() => dark(224)).toBeGreaterThan(20);
  expect(await dark(60)).toBe(0);
});
