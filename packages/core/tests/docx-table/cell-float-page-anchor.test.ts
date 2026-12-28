import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const anchored = (from: string) =>
  `<w:r><w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="${from}"><wp:posOffset>${400 * 12700}</wp:posOffset></wp:positionV><wp:extent cx="508000" cy="508000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;

async function layout(from: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>${anchored(from)}<w:r><w:t>text</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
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
  const page = layoutDocxDocument(doc).pages[0];
  return { image: page?.images[0]?.y, row: page?.cells[0], top: doc.pageSetup.marginTop };
}

describe("DOCX cell pictures anchored to the page or margin (#3711)", () => {
  it("stand where the page says, without stretching the row", async () => {
    const page = await layout("page");
    expect(page.image).toBeCloseTo(400);
    expect(page.row?.height).toBeLessThan(40);
    const margin = await layout("margin");
    expect(margin.image).toBeCloseTo(margin.top + 400);
  });

  it("stay with the paragraph when anchored to it", async () => {
    const own = await layout("paragraph");
    expect(own.image).toBeCloseTo(own.top + 400);
    expect(own.row?.height).toBeGreaterThan(400);
  });
});
