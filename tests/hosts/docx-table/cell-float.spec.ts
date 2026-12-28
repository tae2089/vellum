import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const drawing = `<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:anchor behindDoc="0" layoutInCell="1" distL="114300" distR="114300"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1016000" cy="762000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing>`;

test("DOCX cell text wraps beside a floating picture #2935", async ({ page: p }, info) => {
  const rels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';
  const text = "words that wrap beside the picture ".repeat(6);
  const canvas = await openDocx(
    p,
    table(
      `<w:tr><w:tc><w:p><w:r>${drawing}</w:r><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`,
      "",
      [6000],
    ),
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  // The 80x60pt picture sits at the top right of the 300pt cell from x=54.
  const picture = () => countColors(canvas, { x: 285, y: 58, width: 55, height: 50 });
  await expect.poll(async () => (await picture()).red).toBeGreaterThan(2000);
  await captureTable(p, info, 2935);
  expect((await picture()).dark).toBe(0);
  const beside = await countColors(canvas, { x: 60, y: 56, width: 200, height: 50 });
  expect(beside.dark).toBeGreaterThan(100);
});
