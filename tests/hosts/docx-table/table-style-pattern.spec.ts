import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a table style's first row shows its shading pattern #3714", async ({ page: p }) => {
  const style =
    '<w:style w:type="table" w:styleId="T"><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="horzStripe" w:color="FF0000" w:fill="FFFFFF"/></w:tcPr></w:tblStylePr></w:style>';
  const row = '<w:tr><w:trPr><w:trHeight w:val="600"/></w:trPr><w:tc><w:p/></w:tc></w:tr>';
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook w:firstRow="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row}${row}</w:tbl>`,
    style,
  );
  const red = async (y: number) =>
    (await countColors(canvas, { x: 70, y, width: 60, height: 20 })).red;
  await expect.poll(() => red(58)).toBeGreaterThan(100);
  expect(await red(90)).toBe(0);
});
