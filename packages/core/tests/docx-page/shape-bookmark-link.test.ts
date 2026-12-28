import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const target =
  '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="next"/><w:r><w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
const drawing = (content: string) =>
  `<w:p><w:r><w:drawing><wp:anchor><wp:extent cx="1270000" cy="635000"/><wp:wrapNone/><a:graphic><a:graphicData>${content}</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r><w:r><w:t>body</w:t></w:r></w:p>`;

async function links(content: string) {
  const parts = {
    "word/document.xml": `<w:document><w:body>${drawing(content)}${target}</w:body></w:document>`,
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="img" Type="image" Target="media/a.png"/><Relationship Id="go" Type="hyperlink" Target="#next"/></Relationships>',
    "word/media/a.png": "x",
  };
  const entries = Object.entries(parts).map(([name, data]) => ({
    name,
    data: new TextEncoder().encode(data),
  }));
  const doc = await parseDocxArchive(buildStoredZip(entries), "a.docx");
  return layoutDocxDocument(doc).pages[0]?.links.map((link) => link.destPageIndex);
}

const box = `<wps:wsp><wps:spPr/><wps:txbx><w:txbxContent><w:p><w:hyperlink w:anchor="next"><w:r><w:t>go</w:t></w:r></w:hyperlink></w:p></w:txbxContent></wps:txbx></wps:wsp>`;
const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="635000"/></a:xfrm></wpg:grpSpPr><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"><a:hlinkClick r:id="go"/></pic:cNvPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm></pic:spPr></pic:pic></wpg:wgp>`;

describe("#3718 bookmark links of shapes", () => {
  it("go to the page of the bookmark from a text box and a grouped picture", async () => {
    expect(await links(box)).toEqual([1]);
    expect(await links(group)).toEqual([1]);
  });
});
