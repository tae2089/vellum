import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const box =
  '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wp:anchor behindDoc="1"><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="3810000" cy="1270000"/><wp:wrapNone/><wp:docPr id="1" name="b"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

test("DOCX text over a white box on a black page stays dark #3442", async ({ page: p }) => {
  const settings = `<w:settings ${NS}><w:displayBackgroundShape/></w:settings>`;
  const canvas = await openDocx(
    p,
    `<w:background w:color="000000"/><w:p>${box}<w:r><w:t>MMMMMMMM</w:t></w:r></w:p>${"<w:p/>".repeat(8)}<w:p><w:r><w:t>MMMMMMMM</w:t></w:r></w:p>`,
    "",
    [{ name: "word/settings.xml", data: new TextEncoder().encode(settings) }],
  );
  const inside = () => countColors(canvas, { x: 56, y: 55, width: 100, height: 16 });
  await expect.poll(async () => (await inside()).white).toBeGreaterThan(500);
  expect((await inside()).dark).toBeGreaterThan(20);
  // Below the box, on the black page itself, the text stays white.
  const below = await countColors(canvas, { x: 56, y: 170, width: 100, height: 120 });
  expect(below.white).toBeGreaterThan(20);
});
