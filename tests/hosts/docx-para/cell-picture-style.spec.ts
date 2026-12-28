import { expect, test } from "@playwright/test";
import { openDocx } from "../docx-table/docx-open";
import { countColors } from "../docx-table/pixels";
import { redPng } from "../docx-table/png";
import { table } from "../docx-table-fixture";

test("DOCX legacy cell picture respects paragraph style indent and direct zero #3374", async ({
  page,
}) => {
  const drawing =
    '<w:pict xmlns:v="urn:schemas-microsoft-com:vml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><v:shape style="width:60pt;height:30pt"><v:imagedata r:id="rId1"/></v:shape></w:pict>';
  const row = (props: string) =>
    `<w:tr><w:tc><w:p><w:pPr>${props}</w:pPr><w:r>${drawing}</w:r></w:p></w:tc></w:tr>`;
  const enc = new TextEncoder();
  const pStyle = '<w:pStyle w:val="Target"/>';
  const styles =
    '<w:style w:type="paragraph" w:styleId="Target"><w:pPr><w:ind w:left="1600"/></w:pPr></w:style>';
  const canvas = await openDocx(
    page,
    table(row(pStyle) + row(`${pStyle}<w:ind w:left="0"/>`), "", [6000]),
    styles,
    [
      {
        name: "word/_rels/document.xml.rels",
        data: enc.encode(
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>',
        ),
      },
      { name: "word/media/red.png", data: redPng() },
    ],
  );
  const at = async (x: number, y: number) =>
    (await countColors(canvas, { x, y, width: 30, height: 15 })).red;
  await expect
    .poll(async () => (await countColors(canvas, { x: 50, y: 50, width: 320, height: 130 })).red)
    .toBeGreaterThan(2400);
  expect(await at(144, 60)).toBeGreaterThan(300);
  expect(await at(64, 60)).toBe(0);
  expect(await at(64, 94)).toBeGreaterThan(300);
});
