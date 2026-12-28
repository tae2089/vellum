import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX HTML altChunk keeps inline colour and nested tables #3420", async ({ page: p }) => {
  const rels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk.html"/></Relationships>';
  const html =
    '<p style="color:red;font-size:36pt">MMMM</p><table><tr><td><table><tr><td>in</td></tr></table></td><td>out</td></tr></table>';
  const encode = (value: string) => new TextEncoder().encode(value);
  const canvas = await openDocx(
    p,
    '<w:altChunk xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId9"/>',
    "",
    [
      { name: "word/_rels/document.xml.rels", data: encode(rels) },
      { name: "chunk.html", data: encode(html) },
    ],
  );
  await expect
    .poll(async () => (await countColors(canvas, { x: 54, y: 54, width: 160, height: 50 })).red)
    .toBeGreaterThan(300);
});
