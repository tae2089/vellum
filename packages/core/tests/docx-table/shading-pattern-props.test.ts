import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { DocxParagraph, DocxTable } from "../../src/adapters/docx/docx-types.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const shd = (val: string, fill = "FFFF00") =>
  `<w:shd w:val="${val}" w:color="FF0000" w:fill="${fill}"/>`;
const styles = `<w:styles ${NS}><w:style w:type="paragraph" w:styleId="P"><w:pPr>${shd("pct25")}</w:pPr></w:style></w:styles>`;
const p = (pPr: string) => `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>a</w:t></w:r></w:p>`;
const pattern = { pattern: "pct25", color: "#ff0000" };

async function blocks(body: string) {
  const part = (name: string, xml: string) => ({ name, data: new TextEncoder().encode(xml) });
  const zip = buildStoredZip([
    part("word/document.xml", `<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    part("word/styles.xml", styles),
  ]);
  return (await parseDocxArchive(zip, "a.docx")).blocks;
}

describe("DOCX shading patterns of paragraphs and cells (#3368)", () => {
  it("come from direct or style shading; a direct clear drops the style's", async () => {
    const found = (await blocks(
      p(shd("pct25")) +
        p('<w:pStyle w:val="P"/>') +
        p(`<w:pStyle w:val="P"/>${shd("clear", "00FF00")}`) +
        p(""),
    )) as DocxParagraph[];
    expect(found.map((b) => b.shadingPattern)).toEqual([pattern, pattern, undefined, undefined]);
    expect(found[2]?.shading).toBe("#00ff00");
  });

  it("reach the cell and its paragraphs", async () => {
    const [table] = await blocks(
      `<w:tbl><w:tr><w:tc><w:tcPr>${shd("pct25", "00FFFF")}</w:tcPr>${p("")}</w:tc><w:tc><w:tcPr>${shd("clear")}</w:tcPr>${p(shd("pct25"))}</w:tc></w:tr></w:tbl>`,
    );
    const [first, second] = (table as DocxTable).rows[0] ?? [];
    expect(first?.shadingPattern).toEqual(pattern);
    expect(second?.shadingPattern).toBeUndefined();
    expect(second?.paragraphs[0]?.shadingPattern).toEqual(pattern);
  });
});
