import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

test("DOCX HTML altChunk keeps bold text and table cells #2492", async ({ page: p }, info) => {
  const rels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk.html"/></Relationships>';
  const html = "<p>HHHH <b>HHHH</b></p><table><tr><td>left</td><td>right</td></tr></table>";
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
  await captureTable(p, info, 2492);
  const lines = (await inkLines(canvas)).filter((line) => line.bottom - line.top > 3);
  expect(lines).toHaveLength(2);
  // The second cell starts 120pt after the first; run together the words would be close.
  expect(lines[1].right).toBeGreaterThan(180);
});
