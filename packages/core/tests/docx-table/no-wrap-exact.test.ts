import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const long = "가나다라마바사 ".repeat(5).trim();
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function lines(rowHeight: string, texts = [long], tcPr = "<w:noWrap/>") {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:trPr>${rowHeight}</w:trPr><w:tc><w:tcPr>${tcPr}</w:tcPr>${texts.map(paragraph).join("")}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const cell = layoutDocxDocument(await parseDocxArchive(bytes, "a.docx")).pages[0]?.cells[0];
  return cell?.lines.map((line) => line.runs.map((run) => run.text).join("")) ?? [];
}
const exact = (twips: number) => `<w:trHeight w:val="${twips}" w:hRule="exact"/>`;

describe("DOCX noWrap cell in an exactly tall row (#3445)", () => {
  it("keeps the whole line where wrapping would cut it off", async () => {
    expect(await lines(exact(400))).toEqual([long]);
  });

  it("keeps each paragraph on its line when the wrapped ones would push the next out", async () => {
    expect(await lines(exact(1000), [long, "끝"])).toEqual([long, "끝"]);
  });

  it("still wraps where nothing is lost", async () => {
    expect((await lines(exact(4000))).length).toBeGreaterThan(1);
    expect((await lines("")).length).toBeGreaterThan(1);
    expect((await lines(exact(400), [long], "")).length).toBe(1);
  });
});
