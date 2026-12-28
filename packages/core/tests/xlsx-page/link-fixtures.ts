import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

export const target = "https://example.test/notes?x=1&y=2";
export const anchored = `${target}#part2`;
const rels =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.test/notes?x=1&amp;y=2#old"/></Relationships>';

export function linkedBook(extra = "") {
  return fixtureWorkbookBytes(
    [
      {
        name: "Review",
        rows: [["Spreadsheet link"]],
        tail: `<hyperlinks><hyperlink ref="A1" r:id="link" location="part2" ${extra}/></hyperlinks>`,
      },
    ],
    "",
    [{ name: "xl/worksheets/_rels/sheet1.xml.rels", data: rels }],
  );
}

export function linkedDoc(extra = "") {
  const parts = {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:hyperlink r:id="link" w:anchor="part2" ${extra}><w:r><w:t>Document link</w:t></w:r></w:hyperlink></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": rels,
  };
  return buildStoredZip(
    Object.entries(parts).map(([name, text]) => ({ name, data: new TextEncoder().encode(text) })),
  );
}
