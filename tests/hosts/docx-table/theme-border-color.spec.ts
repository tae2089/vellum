import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX borders and underlines take their theme colour #3443", async ({ page: p }) => {
  const theme =
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
  const canvas = await openDocx(
    p,
    '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="24" w:space="1" w:themeColor="accent1"/></w:pBdr></w:pPr><w:r><w:rPr><w:u w:val="single" w:themeColor="accent1"/><w:sz w:val="72"/></w:rPr><w:t>MMMM</w:t></w:r></w:p>',
    "",
    [{ name: "word/theme/theme1.xml", data: new TextEncoder().encode(theme) }],
  );
  // The underline and the bottom border are red; the letters stay dark.
  await expect
    .poll(async () => (await countColors(canvas, { x: 54, y: 54, width: 200, height: 70 })).red)
    .toBeGreaterThan(400);
});
