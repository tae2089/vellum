import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const anchored = (wrap: string) =>
  `<w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1270000" cy="1270000"/>${wrap}<wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing>`;
const square = '<wp:wrapSquare wrapText="bothSides"/>';
const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
const texts = (count: number) => Array.from({ length: count }, (_, i) => text(`줄${i}`)).join("");

async function layout(cellXml: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${cellXml}</w:tc></w:tr></w:tbl></w:body></w:document>`;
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
  return layoutDocxDocument(doc).pages;
}

/** Every picture stands inside its page, on the page of the line `marker`. */
async function placed(before: number, marker = "그림", wrap = square) {
  const pages = await layout(
    `${texts(before)}<w:p><w:r>${anchored(wrap)}</w:r><w:r><w:t>${marker}</w:t></w:r></w:p>${texts(5)}`,
  );
  const holding = pages.findIndex((page) => page.spans.some((s) => s.text.includes(marker)));
  const images = pages.flatMap((page, at) => page.images.map((image) => ({ at, image, page })));
  expect(images).toHaveLength(1);
  const [found] = images;
  expect(found?.at).toBe(holding);
  expect(found?.image.y).toBeGreaterThanOrEqual(0);
  expect((found?.image.y ?? 0) + (found?.image.height ?? 0)).toBeLessThanOrEqual(
    found?.page.height ?? 0,
  );
  return { pages, found };
}

describe("DOCX pictures of a row split over pages (#3483)", () => {
  it("show on the page of the paragraph that anchors them", async () => {
    const { found } = await placed(60);
    expect(found?.at).toBe(1);
  });

  it("stay on the first page when they fit there", async () => {
    const { found } = await placed(3);
    expect(found?.at).toBe(0);
  });

  it("move on with their paragraph when they would hang over the page's end", async () => {
    for (const before of [36, 40, 44]) await placed(before);
  });

  it("end the row even when a drawing can never be moved clear", async () => {
    const tall = anchored("<wp:wrapTopAndBottom/>").replaceAll('cy="1270000"', 'cy="9100000"');
    const pages = await layout(
      `<w:p><w:pPr><w:spacing w:before="1200"/></w:pPr><w:r>${tall}</w:r></w:p>`,
    );
    expect(pages.flatMap((page) => page.images)).toHaveLength(1);
    expect(pages.length).toBeLessThan(5);
  });

  it("are not lost when they close the cell or stand between paragraphs", async () => {
    for (const before of [36, 44, 60]) {
      const pages = await layout(
        `${texts(before)}<w:p><w:r>${anchored("<wp:wrapTopAndBottom/>")}</w:r></w:p>`,
      );
      const images = pages.flatMap((page) =>
        page.images.map((image) => ({ end: image.y + image.height, height: page.height })),
      );
      expect(images).toHaveLength(1);
      expect(images[0]?.end).toBeLessThanOrEqual(images[0]?.height ?? 0);
    }
  });
});
