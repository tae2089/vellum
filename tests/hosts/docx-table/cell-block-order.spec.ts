import { expect, test } from "@playwright/test";
import { captureTable, paragraph, table } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const drawing = `<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:inline><wp:extent cx="762000" cy="381000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;

test("DOCX cell keeps a picture between its paragraphs #2598", async ({ page: p }, info) => {
  const rels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';
  const canvas = await openDocx(
    p,
    table(
      `<w:tr><w:tc>${paragraph("first")}<w:p><w:r>${drawing}</w:r></w:p>${paragraph("second")}${paragraph("third")}</w:tc></w:tr>`,
      "",
      [3000],
    ),
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  const red = (y: number, height: number) => countColors(canvas, { x: 58, y, width: 70, height });
  await expect.poll(async () => (await red(54, 120)).red).toBeGreaterThan(1500);
  await captureTable(p, info, 2598);
  // "first" takes 54..70pt; the 30pt picture follows it directly.
  expect((await red(72, 26)).red).toBeGreaterThan(1500);
  const text = (await inkLines(canvas)).filter(
    (line) => line.count > 10 && line.bottom - line.top > 4,
  );
  expect(text).toHaveLength(3);
  expect(text[1].top).toBeGreaterThan(100);
});
