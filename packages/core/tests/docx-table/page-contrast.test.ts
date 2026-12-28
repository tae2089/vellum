import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxParagraph, DocxTable } from "../../src/adapters/docx/docx-types.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const numbering = `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
const listed = (props = "") =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>${props}</w:pPr><w:r><w:t>item</w:t></w:r></w:p>`;
const plain = (rPr = "") => `<w:p><w:r><w:rPr>${rPr}</w:rPr><w:t>text</w:t></w:r></w:p>`;
const fill = (hex: string) => `<w:shd w:val="clear" w:fill="${hex}"/>`;

async function parse(body: string, page?: string) {
  const background = page ? `<w:background w:color="${page}"/>` : "";
  const part = (name: string, xml: string) => ({ name, data: new TextEncoder().encode(xml) });
  const bytes = buildStoredZip([
    part(
      "word/document.xml",
      `<w:document ${NS}>${background}<w:body>${body}</w:body></w:document>`,
    ),
    part("word/numbering.xml", numbering),
    part("word/settings.xml", `<w:settings ${NS}><w:displayBackgroundShape/></w:settings>`),
  ]);
  return (await parseDocxArchive(bytes, "a.docx")).blocks;
}
const color = (p: unknown) => (p as DocxParagraph).runs[0]?.style.color;
const marker = (p: unknown) => (p as DocxParagraph).listMarkerStyle?.color;

describe("DOCX automatic colour on black (#3442)", () => {
  it("lights the list number of a black paragraph, in the body and in a cell", async () => {
    const [body] = await parse(listed(fill("000000")));
    expect(marker(body)).toBe("#ffffff");
    const [table] = await parse(
      `<w:tbl><w:tr><w:tc><w:tcPr>${fill("000000")}</w:tcPr>${listed()}</w:tc></w:tr></w:tbl>`,
    );
    expect(marker((table as DocxTable).rows[0]?.[0]?.paragraphs[0])).toBe("#ffffff");
  });

  it("lights text and numbers on a black page, but not over light fills or chosen colours", async () => {
    const cellXml = (tcPr: string) => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${plain()}</w:tc>`;
    const blocks = await parse(
      `${plain()}${listed()}${plain('<w:color w:val="FF0000"/>')}${plain('<w:highlight w:val="yellow"/>')}<w:tbl><w:tr>${cellXml("")}${cellXml(fill("FFFF00"))}</w:tr></w:tbl>`,
      "000000",
    );
    expect(blocks.slice(0, 4).map(color)).toEqual(["#ffffff", "#ffffff", "#ff0000", "#111827"]);
    expect(marker(blocks[1])).toBe("#ffffff");
    const [open, yellow] = (blocks[4] as DocxTable).rows[0] ?? [];
    expect(color(open?.paragraphs[0])).toBe("#ffffff");
    expect(color(yellow?.paragraphs[0])).toBe("#111827");
  });

  it("changes nothing on an ordinary or pale page", async () => {
    for (const page of [undefined, "FFF2CC"]) {
      const [first, second] = await parse(`${plain()}${listed()}`, page);
      expect(color(first)).toBe("#111827");
      expect(marker(second)).not.toBe("#ffffff");
    }
  });
});
