import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const extent = (pt: number) => `<wp:extent cx="${pt * 12700}" cy="${pt * 12700}"/>`;
const graphic = `<wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic>`;
const inline = (pt: number) =>
  `<w:r><w:drawing><wp:inline>${extent(pt)}${graphic}</wp:inline></w:drawing></w:r>`;
const anchored = `<w:r><w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>${extent(60)}<wp:wrapSquare wrapText="bothSides"/>${graphic}</wp:anchor></w:drawing></w:r>`;
const exact = `<w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>`;

async function images(rowProps: string, paragraph: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${rowProps}<w:tc><w:p>${paragraph}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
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
  return layoutDocxDocument(doc).pages[0]?.images ?? [];
}

describe("DOCX pictures in a row of exact height (#3486)", () => {
  it("are cut at the row, alone or beside text", async () => {
    for (const paragraph of [inline(60), `<w:r><w:t>가</w:t></w:r>${inline(60)}`]) {
      const [image] = await images(exact, paragraph);
      expect(image?.clip).toMatchObject({ height: 20, width: 150 });
      expect(image?.clip?.y).toBeLessThan((image?.y ?? 0) + (image?.height ?? 0));
    }
  });

  it("still show their top when the row is far lower than they are", async () => {
    const [image] = await images(exact, inline(100));
    expect(image?.clip).toMatchObject({ height: 20 });
  });

  it("are left whole when they fit, float, or the row may grow", async () => {
    for (const [row, paragraph] of [
      [exact, inline(10)],
      [exact, anchored],
      ["", inline(60)],
    ] as const) {
      const [image] = await images(row, paragraph);
      expect(image).toBeDefined();
      expect(image?.clip).toBeUndefined();
    }
  });
});
