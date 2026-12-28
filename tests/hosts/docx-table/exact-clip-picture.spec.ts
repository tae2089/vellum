import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const picture =
  '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><wp:extent cx="762000" cy="762000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:inline></w:drawing>';
const rels =
  '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';

test("DOCX a large picture is cut at an exactly tall row #3486", async ({ page: p }) => {
  // A 60pt picture in a 20pt row from y=54.
  const row = `<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r>${picture}</w:r></w:p></w:tc></w:tr>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${row}</w:tbl>`,
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  const red = async (y: number, height: number) =>
    (await countColors(canvas, { x: 70, y, width: 30, height })).red;
  await expect.poll(() => red(56, 16)).toBeGreaterThan(200);
  expect(await red(80, 30)).toBe(0);
});
