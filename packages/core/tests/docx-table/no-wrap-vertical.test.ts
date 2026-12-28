import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const long = "가나다라마바사 ".repeat(5).trim();

async function cell(tcPr: string, trPr = '<w:trHeight w:val="600"/>') {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="600"/></w:tblGrid><w:tr><w:trPr>${trPr}</w:trPr><w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:r><w:t>${long}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const found = layoutDocxDocument(await parseDocxArchive(bytes, "a.docx")).pages[0]?.cells[0];
  return { height: found?.height ?? 0, lines: found?.lines.length ?? 0 };
}

describe("DOCX vertical noWrap cell (#3445)", () => {
  it("keeps one column and grows the row for it", async () => {
    for (const direction of ["tbRl", "btLr"]) {
      const laid = await cell(`<w:noWrap/><w:textDirection w:val="${direction}"/>`);
      expect(laid.lines).toBe(1);
      expect(laid.height).toBeGreaterThan(200);
    }
  });

  it("still wraps vertical text without noWrap at the row height", async () => {
    expect((await cell('<w:textDirection w:val="tbRl"/>')).lines).toBeGreaterThan(1);
  });
});
