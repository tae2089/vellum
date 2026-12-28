import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX HTML altChunk applies style sheet classes #3723", async ({ page: p }) => {
  const rels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk.html"/></Relationships>';
  const html =
    '<head><style>.fill { background-color: red }</style></head><body><table><tr><td class="fill">MMMM</td></tr></table></body>';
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
    .poll(async () => (await countColors(canvas, { x: 54, y: 54, width: 110, height: 16 })).red)
    .toBeGreaterThan(500);
});
