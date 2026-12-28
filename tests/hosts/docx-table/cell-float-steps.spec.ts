import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const anchored = (side: string, height: number) =>
  `<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>${side}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1016000" cy="${height * 12700}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
const rels =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';

test("DOCX cell text widens as each picture ends #3726", async ({ page: p }) => {
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:p>${anchored("left", 30)}${anchored("right", 90)}<w:r><w:t>${"MMMM ".repeat(80)}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  // Below the short picture, text reaches back to the cell's left edge (x=60).
  const dark = async (x: number, y: number) =>
    (await countColors(canvas, { x, y, width: 50, height: 30 })).dark;
  await expect.poll(() => dark(62, 90)).toBeGreaterThan(30);
  expect(await dark(62, 55)).toBe(0);
});
