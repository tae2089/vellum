import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const picture =
  '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1016000" cy="381000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const rels =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';

test("DOCX a cell paragraph takes the whole width again below a picture #3447", async ({
  page: p,
}) => {
  const words = "MMMM ".repeat(40);
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>${picture}<w:r><w:t>${words}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  const dark = async (y: number, height = 40) =>
    (await countColors(canvas, { x: 200, y, width: 50, height })).dark;
  // Right of x=200 is under the picture at the top, and text again below it.
  await expect.poll(() => dark(100)).toBeGreaterThan(30);
  expect(await dark(55, 25)).toBe(0);
});
