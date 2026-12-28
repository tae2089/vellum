import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX text filled with a theme colour is drawn in it #3452", async ({ page: p }) => {
  const theme =
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
  const canvas = await openDocx(
    p,
    '<w:p><w:r><w:rPr><w:sz w:val="96"/><w14:textFill xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:solidFill><w14:schemeClr w14:val="accent1"/></w14:solidFill></w14:textFill></w:rPr><w:t>MMMM</w:t></w:r></w:p>',
    "",
    [{ name: "word/theme/theme1.xml", data: new TextEncoder().encode(theme) }],
  );
  await expect
    .poll(async () => (await countColors(canvas, { x: 54, y: 54, width: 160, height: 70 })).red)
    .toBeGreaterThan(400);
});
