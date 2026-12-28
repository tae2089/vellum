import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxTable } from "../../src/adapters/docx/docx-types.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const level = (ind: string) =>
  `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr>${ind}</w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
const styles = `<w:styles ${NS}><w:style w:type="table" w:styleId="T"><w:pPr><w:ind w:left="720"/></w:pPr></w:style></w:styles>`;
const listed = (ind = "") =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>${ind}</w:pPr><w:r><w:t>a</w:t></w:r></w:p>`;

async function indent(ind: string, paragraph = listed()) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  const part = (name: string, value: string) => ({ name, data: new TextEncoder().encode(value) });
  const doc = await parseDocxArchive(
    buildStoredZip([
      part("word/document.xml", xml),
      part("word/styles.xml", styles),
      part("word/numbering.xml", level(ind)),
    ]),
    "a.docx",
  );
  return (doc.blocks[0] as DocxTable).rows[0]?.[0]?.paragraphs[0]?.indentLeft;
}

describe("DOCX table style indent on list paragraphs (#3712)", () => {
  it("applies where neither the level nor the paragraph states one", async () => {
    expect(await indent("")).toBe(36);
  });

  it("gives way to the level and to the paragraph", async () => {
    expect(await indent('<w:ind w:left="200"/>')).toBe(10);
    expect(await indent("", listed('<w:ind w:left="0"/>'))).toBe(0);
  });
});
