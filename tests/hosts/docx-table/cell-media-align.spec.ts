import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const drawing = `<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:inline><wp:extent cx="762000" cy="381000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
const picture = (pPr: string) =>
  `<w:tr><w:tc><w:p><w:pPr>${pPr}</w:pPr><w:r>${drawing}</w:r></w:p></w:tc></w:tr>`;

test("DOCX pictures in cells follow alignment and indent #2863", async ({ page: p }, info) => {
  const rels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';
  const canvas = await openDocx(
    p,
    table(
      picture('<w:jc w:val="right"/>') +
        picture('<w:jc w:val="center"/>') +
        picture('<w:ind w:left="1000"/>'),
      "",
      [6000],
    ),
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  await expect
    .poll(async () => (await countColors(canvas, { x: 50, y: 50, width: 320, height: 130 })).red)
    .toBeGreaterThan(3000);
  await captureTable(p, info, 2863);
  // A 300pt cell from x=54; the pictures are 60x30pt on rows about 34pt tall.
  const at = async (x: number, row: number) =>
    (await countColors(canvas, { x, y: 60 + row * 34, width: 30, height: 15 })).red;
  expect(await at(310, 0)).toBeGreaterThan(300);
  expect(await at(190, 1)).toBeGreaterThan(300);
  expect(await at(120, 2)).toBeGreaterThan(300);
  expect(await at(64, 2)).toBe(0);
});
