import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const shape =
  '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>508000</wp:posOffset></wp:positionV><wp:extent cx="508000" cy="508000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="s"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

test("DOCX a floating shape in a cell stands where it says #3446", async ({ page: p }) => {
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>${shape}<w:r><w:t>MMMM</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
  );
  const red = async (x: number, y: number) =>
    (await countColors(canvas, { x, y, width: 20, height: 20 })).red;
  // On the right of the 200pt cell, 40pt below the top of the row (y=54).
  await expect.poll(() => red(220, 104)).toBeGreaterThan(100);
  expect(await red(220, 60)).toBe(0);
  expect(await red(70, 104)).toBe(0);
});
