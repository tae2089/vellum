import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';
const picture = '<a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic>';
const shape =
  '<a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>';
const anchored = (graphic: string, down = 0, extra = "", width = 40, behind = 0) =>
  `<w:r><w:drawing><wp:anchor behindDoc="${behind}"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>${down * 12700}</wp:posOffset></wp:positionV><wp:extent cx="${width * 12700}" cy="${40 * 12700}"/>${extra || '<wp:wrapSquare wrapText="bothSides"/>'}<wp:docPr id="1" name="p"/>${graphic}</wp:anchor></w:drawing></w:r>`;

async function cell(inner: string, trPr = "") {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${trPr}<w:tc><w:p>${inner}<w:r><w:t>글</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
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
  return { page, box: page?.cells[0], line: page?.cells[0]?.lines[0] };
}

describe("DOCX floating objects in a table cell (#3446)", () => {
  it("stand as far below their paragraph as they say", async () => {
    const level = await cell(anchored(picture));
    const lower = await cell(anchored(picture, 40));
    expect((lower.page?.images[0]?.y ?? 0) - (level.page?.images[0]?.y ?? 0)).toBeCloseTo(40);
    expect((lower.box?.height ?? 0) - (level.box?.height ?? 0)).toBeCloseTo(40);
  });

  it("wrap text around a shape on the right", async () => {
    const { page, box, line } = await cell(anchored(shape));
    const [drawn] = page?.shapes ?? [];
    // 200pt cell from x=54: the 40pt shape ends at its text edge.
    expect(drawn?.x).toBeCloseTo(54 + 200 - 6 - 40);
    expect((line?.y ?? 99) - (box?.y ?? 0)).toBeLessThan(10);
    expect(box?.height).toBeCloseTo(40);
  });

  it("keep text readable beside and under what leaves no room", async () => {
    const wide = await cell(anchored(shape, 0, "", 190));
    expect(wide.line?.y ?? 0).toBeGreaterThanOrEqual((wide.box?.y ?? 0) + 40);
    const behind = await cell(anchored(shape, 0, "<wp:wrapNone/>", 100, 1));
    expect(behind.page?.shapes[0]?.behind).toBe(true);
    const picture2 = await cell(anchored(picture, 0, "<wp:wrapNone/>", 100, 1));
    expect(picture2.page?.images[0]?.behindDoc).toBe(true);
  });

  it("stay when they hang below a row of exact height", async () => {
    const exact = '<w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>';
    const { page } = await cell(anchored(picture, 40), exact);
    expect(page?.images).toHaveLength(1);
  });
});
