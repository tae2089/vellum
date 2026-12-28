import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxTable } from "../../src/adapters/docx/docx-types.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const styles = `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Own"><w:pPr><w:ind w:left="200"/></w:pPr><w:rPr><w:rFonts w:ascii="Georgia"/></w:rPr></w:style><w:style w:type="table" w:styleId="T"><w:pPr><w:ind w:left="1440" w:firstLine="200"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New"/><w:u w:val="single"/><w:caps/><w:strike/></w:rPr></w:style></w:styles>`;

async function paragraphs(body: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tr><w:tc>${body}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  const part = (name: string, value: string) => ({ name, data: new TextEncoder().encode(value) });
  const doc = await parseDocxArchive(
    buildStoredZip([part("word/document.xml", xml), part("word/styles.xml", styles)]),
    "a.docx",
  );
  return (doc.blocks[0] as DocxTable).rows[0]?.[0]?.paragraphs ?? [];
}
const p = (pPr = "", rPr = "") =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>a</w:t></w:r></w:p>`;

describe("DOCX table style fonts, decoration and indent (#3434)", () => {
  it("applies them over the document defaults", async () => {
    const [first] = await paragraphs(p());
    expect(first?.runs[0]?.style).toMatchObject({
      fontFamily: "Courier New",
      underline: true,
      caps: true,
      strike: true,
    });
    expect(first).toMatchObject({ indentLeft: 72, firstLineIndent: 10 });
  });

  it("ranks below the paragraph style and direct formatting", async () => {
    const [own, direct] = await paragraphs(
      p('<w:pStyle w:val="Own"/>') +
        p('<w:ind w:left="0"/>', '<w:u w:val="none"/><w:caps w:val="0"/>'),
    );
    expect(own?.runs[0]?.style.fontFamily).toBe("Georgia");
    expect(own?.indentLeft).toBe(10);
    expect(direct?.indentLeft).toBe(0);
    expect(direct?.runs[0]?.style.underline).toBe(false);
    expect(direct?.runs[0]?.style.caps).toBeFalsy();
  });
});
