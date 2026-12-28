import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";
import { redPng } from "./png";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const behind =
  '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:anchor behindDoc="1"><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="3810000" cy="508000"/><wp:wrapNone/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const rels =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';

test("DOCX text over a dark picture on a black page is light #3719", async ({ page: p }) => {
  const encode = (xml: string) => new TextEncoder().encode(xml);
  const canvas = await openDocx(
    p,
    `<w:background w:color="000000"/><w:p>${behind}<w:r><w:t>MMMMMMMM</w:t></w:r></w:p>`,
    "",
    [
      {
        name: "word/settings.xml",
        data: encode(`<w:settings ${NS}><w:displayBackgroundShape/></w:settings>`),
      },
      { name: "word/_rels/document.xml.rels", data: encode(rels) },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  // The red picture is darker than two fifths; the text on it is white.
  await expect
    .poll(async () => (await countColors(canvas, { x: 56, y: 55, width: 100, height: 16 })).white)
    .toBeGreaterThan(20);
});
