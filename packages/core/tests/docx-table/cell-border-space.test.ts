import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const bordered = (space: number) => {
  const side = (name: string) => `<w:${name} w:val="single" w:sz="4" w:space="${space}"/>`;
  return `<w:p><w:pPr><w:pBdr>${["top", "left", "bottom", "right"].map(side).join("")}</w:pBdr><w:spacing w:after="0"/></w:pPr><w:r><w:t>칸</w:t></w:r></w:p>`;
};

async function cells(paragraphs: string) {
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const [cell, box] =
    layoutDocxDocument(await parseDocxArchive(bytes, "a.docx")).pages[0]?.cells ?? [];
  const lines = [...(cell?.lines ?? []), ...(box?.lines ?? [])];
  return { cell, box, lines };
}

describe("DOCX paragraph border spacing in a table cell (#3363)", () => {
  it("keeps the border away from the text by its space", async () => {
    const tight = await cells(bordered(0));
    const roomy = await cells(bordered(9));
    expect((roomy.cell?.height ?? 0) - (tight.cell?.height ?? 0)).toBeCloseTo(18);
    expect((roomy.lines[0]?.x ?? 0) - (tight.lines[0]?.x ?? 0)).toBeCloseTo(9);
    expect((roomy.lines[0]?.y ?? 0) - (tight.lines[0]?.y ?? 0)).toBeCloseTo(9);
    expect(roomy.box).toMatchObject({ x: tight.box?.x, width: tight.box?.width });
  });

  it("spaces a run of like paragraphs only at its ends and keeps one box", async () => {
    const two = await cells(bordered(9).repeat(2));
    const one = await cells(bordered(9));
    const content = (await cells(bordered(0))).box?.height ?? 0;
    expect((two.box?.height ?? 0) - (one.box?.height ?? 0)).toBeCloseTo(content);
  });
});
