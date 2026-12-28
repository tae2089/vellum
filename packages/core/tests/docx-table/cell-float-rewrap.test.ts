import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const picture = `<w:r><w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1016000" cy="381000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
const words = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");

async function lines(drawing: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>${drawing}<w:r><w:t>${words}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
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
  return (cell?.lines ?? []).map((line) => ({
    top: line.y - (cell?.y ?? 0),
    width: Math.max(...line.runs.map((run) => run.x + run.width)),
    text: line.runs.map((run) => run.text).join(""),
  }));
}

describe("DOCX long cell paragraph beside a picture (#3447)", () => {
  it("takes the whole cell again below it, keeping every word", async () => {
    const laid = await lines(picture);
    const beside = laid.filter((line) => line.top < 30);
    const under = laid.filter((line) => line.top >= 36);
    expect(Math.max(...beside.map((line) => line.width))).toBeLessThanOrEqual(108);
    expect(Math.max(...under.map((line) => line.width))).toBeGreaterThan(150);
    expect(
      laid
        .map((line) => line.text)
        .join(" ")
        .split(/\s+/)
        .filter(Boolean),
    ).toEqual(words.split(" "));
    const tops = laid.map((line) => line.top);
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  });

  it("lays a paragraph without a picture as before", async () => {
    expect(Math.max(...(await lines("")).map((line) => line.width))).toBeGreaterThan(150);
  });
});
