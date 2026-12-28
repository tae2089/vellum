import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const pic =
  '<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

async function laid(inner: string, vert = "horz") {
  const box = `<wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx><wps:bodyPr vert="${vert}"/>`;
  const xml = `<w:document><w:body><w:p><w:r><w:drawing><wp:anchor><wp:extent cx="1270000" cy="1270000"/><wp:wrapNone/><a:graphic><a:graphicData><wps:wsp><wps:spPr/>${box}</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p></w:body></w:document>`;
  const rels =
    '<Relationships><Relationship Id="img" Type="image" Target="media/a.png"/></Relationships>';
  const entries = [
    ["word/document.xml", xml],
    ["word/_rels/document.xml.rels", rels],
    ["word/media/a.png", "x"],
  ].map(([name = "", data = ""]) => ({ name, data: new TextEncoder().encode(data) }));
  const doc = await parseDocxArchive(buildStoredZip(entries), "a.docx");
  return layoutDocxDocument(doc).pages[0];
}

describe("a text box that holds a picture", () => {
  it("shows its text and the picture", async () => {
    const page = await laid(p(run("caption")) + p(pic));
    expect(page?.fullText).toContain("caption");
    expect(page?.images).toHaveLength(1);
    expect(page?.shapes).toHaveLength(1);
  });

  it("keeps the picture of a box without text, and of a vertical box", async () => {
    expect((await laid(p(pic)))?.images).toHaveLength(1);
    const vertical = await laid(p(run("caption")) + p(pic), "eaVert");
    expect(vertical?.fullText).toContain("caption");
    expect(vertical?.images).toHaveLength(1);
  });

  it("keeps the picture of a table in the box", async () => {
    const table = `<w:tbl><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc>${p(pic + run("cell"))}</w:tc></w:tr></w:tbl>`;
    const page = await laid(table + p(""));
    expect(page?.fullText).toContain("cell");
    expect(page?.images).toHaveLength(1);
  });

  // A plain picture, and a box without one, read as before.
  it("leaves plain pictures and plain boxes alone", async () => {
    expect((await laid(p(run("only"))))?.images).toHaveLength(0);
  });
});
