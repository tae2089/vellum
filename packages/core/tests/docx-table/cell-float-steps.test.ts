import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const anchored = (side: string, height: number) =>
  `<w:r><w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>${side}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1016000" cy="${height * 12700}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
const words = Array.from({ length: 160 }, (_, i) => `w${i}`).join(" ");

describe("DOCX cell text beside pictures of different heights (#3726)", () => {
  it("widens each time one of them ends", async () => {
    // A 300pt cell with an 80pt picture either side: 30pt tall on the left, 90pt on the right.
    const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:p>${anchored("left", 30)}${anchored("right", 90)}<w:r><w:t>${words}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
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
    const cell = layoutDocxDocument(doc).pages[0]?.cells[0];
    const lines = (cell?.lines ?? []).map((line) => ({
      top: line.y - (cell?.y ?? 0),
      left: line.x - (cell?.x ?? 0),
      width: Math.max(...line.runs.map((run) => run.x + run.width)),
      text: line.runs.map((run) => run.text).join(""),
    }));
    const between = lines.filter((line) => line.top > 40 && line.top < 75);
    const under = lines.filter((line) => line.top > 100);
    expect(between.length).toBeGreaterThan(0);
    for (const line of between) expect(line.left).toBeLessThan(10);
    expect(Math.max(...between.map((line) => line.width))).toBeGreaterThan(150);
    expect(Math.max(...under.map((line) => line.width))).toBeGreaterThan(230);
    expect(
      lines
        .map((line) => line.text)
        .join(" ")
        .split(/\s+/)
        .filter(Boolean),
    ).toEqual(words.split(" "));
  });
});
