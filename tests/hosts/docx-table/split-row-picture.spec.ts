import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const picture =
  '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1270000" cy="1270000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing>';
const rels =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';
const line = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

test("DOCX a floating picture of a split row shows on its paragraph's page #3483", async ({
  page: p,
}) => {
  const cell = `${line("a").repeat(60)}<w:p><w:r>${picture}</w:r><w:r><w:t>anchor</w:t></w:r></w:p>${line("b")}`;
  await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`,
    "",
    [
      { name: "word/_rels/document.xml.rels", data: new TextEncoder().encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  await button(p, "Page 2").click();
  const canvas = p.locator(".viewport canvas").nth(1);
  const red = async () =>
    (await countColors(canvas, { x: 260, y: 40, width: 90, height: 700 })).red;
  await expect.poll(red).toBeGreaterThan(1000);
});
