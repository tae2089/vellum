import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#3374 VML cell pictures use inherited indent, preserve plain cells and respect a direct zero", async () => {
  const drawing =
    '<w:pict><v:shape style="width:60pt;height:30pt"><v:imagedata r:id="pic1"/></v:shape></w:pict>';
  const row = (props: string) =>
    `<w:tr><w:tc><w:p><w:pPr>${props}</w:pPr><w:r>${drawing}</w:r></w:p></w:tc></w:tr>`;
  const child = '<w:pStyle w:val="Child"/>';
  const xml = `<w:document><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row("")}${row(child)}${row(`${child}<w:ind w:left="0"/>`)}${row('<w:ind w:left="1600"/>')}</w:tbl></w:body></w:document>`;
  const styles =
    '<w:styles><w:style w:type="paragraph" w:styleId="Inset"><w:pPr><w:ind w:left="1600"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Inset"/></w:style></w:styles>';
  const links =
    '<Relationships><Relationship Id="pic1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';
  const entries = {
    "word/document.xml": xml,
    "word/styles.xml": styles,
    "word/_rels/document.xml.rels": links,
  };
  const enc = new TextEncoder();
  const archive = buildStoredZip(
    Object.entries(entries).map(([name, text]) => ({ name, data: enc.encode(text) })),
  );
  const page = layoutDocxDocument(await parseDocxArchive(archive, "pictures.docx")).pages[0];
  const images = page?.images ?? [];
  expect(images).toHaveLength(4);
  const x = images[0]?.x ?? 0;
  expect(images.map((image) => image.x - x)).toEqual([0, 80, 0, 80]);
});
