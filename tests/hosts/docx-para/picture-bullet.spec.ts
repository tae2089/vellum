import { expect, test } from "@playwright/test";
import { openDocx } from "../docx-table/docx-open";
import { countColors } from "../docx-table/pixels";
import { redPng } from "../docx-table/png";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX paints a real picture bullet and still draws a dot for a missing image #3366", async ({
  page,
}) => {
  const ns =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const pic = (id: number, rel: string) =>
    `<w:numPicBullet w:numPicBulletId="${id}"><w:pict><v:shape style="width:14pt;height:12pt"><v:imagedata r:id="${rel}"/></v:shape></w:pict></w:numPicBullet>`;
  const lvl = (id: number) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlPicBulletId w:val="${id}"/><w:pPr><w:ind w:left="600" w:hanging="600"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
  const row = (id: number, text: string) =>
    `<w:p><w:pPr><w:numPr><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const enc = new TextEncoder();
  await recordTextPaint(page);
  const canvas = await openDocx(page, row(1, "Valid picture") + row(2, "Missing picture"), "", [
    {
      name: "word/numbering.xml",
      data: enc.encode(
        `<w:numbering ${ns}>${pic(1, "r1")}${pic(2, "r2")}${lvl(1)}${lvl(2)}</w:numbering>`,
      ),
    },
    {
      name: "word/_rels/numbering.xml.rels",
      data: enc.encode(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/bullet.png"/></Relationships>',
      ),
    },
    { name: "word/media/bullet.png", data: redPng() },
  ]);
  await expect
    .poll(async () => (await countColors(canvas, { x: 40, y: 50, width: 65, height: 50 })).red)
    .toBeGreaterThan(50);
  const paint = await readTextPaint(page);
  const dots = new Set(paint.filter(({ text }) => text === "•").map(({ x, y }) => `${x}:${y}`));
  expect(dots.size).toBe(1);
});
