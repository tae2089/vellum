import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const rels =
  '<Relationships><Relationship Id="rLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/help" TargetMode="External"/></Relationships>';

test("#2952 carries authored DOCX link descriptions through plain and tabbed layout", async () => {
  const link = (text: string, tooltip = "") =>
    `<w:hyperlink r:id="rLink"${tooltip ? ` w:tooltip="${tooltip}"` : ""}><w:r><w:t>${text}</w:t></w:r></w:hyperlink>`;
  const body = `<w:p>${link("plain", "Plain help")}${link("fallback")}</w:p><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1800"/></w:tabs></w:pPr><w:r><w:t>A</w:t><w:tab/></w:r>${link("tabbed", "Tabbed help")}</w:p>`;
  const encoder = new TextEncoder();
  const bytes = buildStoredZip([
    {
      name: "word/document.xml",
      data: encoder.encode(`<w:document><w:body>${body}</w:body></w:document>`),
    },
    { name: "word/_rels/document.xml.rels", data: encoder.encode(rels) },
  ]);
  const parsed = await parseDocxArchive(bytes, "tooltip.docx");
  expect(layoutDocxDocument(parsed).pages[0]?.links.map(({ tooltip }) => tooltip)).toEqual([
    "Plain help",
    undefined,
    "Tabbed help",
  ]);
});
