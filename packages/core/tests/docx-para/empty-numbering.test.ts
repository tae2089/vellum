import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";

test("#2840 allocates a line for an empty paragraph with a list marker", () => {
  const para: DocxParagraph = {
    kind: "paragraph",
    runs: [],
    indentLeft: 18,
    spaceBefore: 0,
    spaceAfter: 0,
    defaultFontSize: 10,
    align: "left",
    listMarker: "8.",
  };
  const { lines, totalHeight } = layoutParagraphIntoLines(para, 36, 24, 300);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    listMarker: "8.",
    y: 24,
    runs: [{ text: "", width: 0, style: { fontSize: 10 } }],
  });
  expect(totalHeight).toBeCloseTo(10 * 1.15);
  expect((lines[0]?.x ?? 0) - (lines[0]?.listMarkerOffset ?? 0)).toBeCloseTo(54);
});

test("#2840 keeps a marker after a leading page break", async () => {
  const numbering =
    '<w:numbering><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"/></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  const props = '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>';
  const body = `<w:p>${props}<w:r><w:t>First</w:t></w:r></w:p><w:p>${props}<w:r><w:br w:type="page"/></w:r></w:p>`;
  const encoder = new TextEncoder();
  const archive = buildStoredZip([
    {
      name: "word/document.xml",
      data: encoder.encode(`<w:document><w:body>${body}</w:body></w:document>`),
    },
    { name: "word/numbering.xml", data: encoder.encode(numbering) },
  ]);
  const doc = await parseDocxArchive(archive, "page-break.docx");
  const layout = layoutDocxDocument(doc);
  expect(layout.pages.map((page) => page.lines.flatMap((line) => line.listMarker ?? []))).toEqual([
    ["1."],
    ["2."],
  ]);
});
