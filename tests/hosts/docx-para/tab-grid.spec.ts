import { expect, test } from "@playwright/test";
import { openDocx } from "../docx-table/docx-open";
import { redPng } from "../docx-table/png";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX aligns default tab columns after hard breaks and inline pictures #3367", async ({
  page,
}) => {
  const drawing =
    '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><wp:inline><wp:extent cx="127000" cy="127000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
  const part = (name: string, xml: string) => ({ name, data: new TextEncoder().encode(xml) });
  const row = (prefix: string, value: string) =>
    `<w:p><w:r>${prefix}<w:tab/><w:t>${value}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openDocx(
    page,
    row("<w:t>A</w:t>", "Control") +
      row("<w:t>Title</w:t><w:br/><w:t>B</w:t>", "After break") +
      row(drawing, "After picture"),
    "",
    [
      part("word/settings.xml", '<w:settings><w:defaultTabStop w:val="1440"/></w:settings>'),
      part(
        "word/_rels/document.xml.rels",
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>',
      ),
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  const paint = await readTextPaint(page);
  const point = (name: string) => {
    const found = paint.find(({ text }) => text.trim().endsWith(name));
    expect(found, name).toBeDefined();
    return found ?? { x: 0, y: 0 };
  };
  expect(point("After break").y).toBeGreaterThan(point("Title").y);
  expect(Math.abs(point("After break").x - point("Control").x)).toBeLessThan(2);
  expect(Math.abs(point("After picture").x - point("Control").x)).toBeLessThan(2);
});
