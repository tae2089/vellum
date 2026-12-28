import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxTable } from "../../src/adapters/docx/docx-types.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';

async function cellRuns(paragraph: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const doc = await parseDocxArchive(bytes, "a.docx");
  const table = doc.blocks[0] as DocxTable;
  return table.rows[0]?.[0]?.paragraphs.flatMap((p) => p.runs) ?? [];
}
async function bodyRuns(paragraph: string) {
  const xml = `<w:document ${NS}><w:body>${paragraph}</w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const [block] = (await parseDocxArchive(bytes, "a.docx")).blocks;
  return block?.kind === "paragraph" ? block.runs : [];
}
const text = async (paragraph: string) => (await cellRuns(paragraph)).map((r) => r.text).join("");

describe("DOCX cell paragraphs read like body paragraphs (#3422)", () => {
  it("reads a simple page field as a field, like the body does", async () => {
    const paragraph =
      '<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>';
    const inCell = await cellRuns(paragraph);
    expect(inCell).toEqual(await bodyRuns(paragraph));
    expect(inCell.length).toBeGreaterThan(0);
  });

  it("says where a subdocument was", async () => {
    expect(await text('<w:p><w:subDoc r:id="x"/></w:p>')).toBe("[Unsupported subdocument]");
  });

  it("keeps the preview picture of an embedded object", async () => {
    const xml = `<w:document ${NS} xmlns:v="urn:schemas-microsoft-com:vml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:object><v:shape style="width:40pt;height:30pt"><v:imagedata r:id="rId1"/></v:shape></w:object></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const rels =
      '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/></Relationships>';
    const part = (name: string, value: string) => ({ name, data: new TextEncoder().encode(value) });
    const doc = await parseDocxArchive(
      buildStoredZip([
        part("word/document.xml", xml),
        part("word/_rels/document.xml.rels", rels),
        part("word/media/a.png", "png"),
      ]),
      "a.docx",
    );
    const cell = (doc.blocks[0] as DocxTable).rows[0]?.[0];
    // It stands in the line of text, like Word draws it (#3722).
    expect(cell?.media).toBeUndefined();
    expect(cell?.paragraphs[0]?.runs[0]?.style.inline).toMatchObject({
      kind: "image",
      widthPt: 40,
      heightPt: 30,
    });
  });

  it("keeps the colour of an equation", async () => {
    const runs = await cellRuns(
      '<w:p><m:oMath><m:r><w:rPr><w:color w:val="FF0000"/></w:rPr><m:t>x</m:t></m:r></m:oMath></w:p>',
    );
    expect(runs[0]?.style.color).toBe("#ff0000");
  });

  it("leaves ordinary cell text, links and complex fields alone", async () => {
    expect(await text("<w:p><w:r><w:t>plain 칸</w:t></w:r></w:p>")).toBe("plain 칸");
    expect(
      await text('<w:p><w:hyperlink w:anchor="a"><w:r><w:t>go</w:t></w:r></w:hyperlink></w:p>'),
    ).toBe("go");
    const complex =
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DATE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2026</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    expect(await text(complex)).toBe("2026");
  });
});
