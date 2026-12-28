import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
const rows = Array.from({ length: 8 }, (_, i) => `<w:tr><w:tc>${text(`row${i}`)}</w:tc></w:tr>`);
const table = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows.join("")}</w:tbl>`;

async function lay(content: string) {
  const box = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="381000"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${box}${text("after")}</w:body></w:document>`;
  const zip = buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]);
  const [page] = layoutDocxDocument(await parseDocxArchive(zip, "a.docx")).pages;
  const shape = page?.shapes[0];
  return {
    bottom: (shape?.y ?? 0) + (shape?.height ?? 0),
    cells: shape?.cells ?? [],
    lines: shape?.lines ?? [],
    after: page?.lines.find((line) => line.runs[0]?.text === "after")?.y ?? 0,
  };
}

describe("#2594 auto-fit boxes that hold a table", () => {
  it("make room for a table alone", async () => {
    const { bottom, cells, after } = await lay(table);
    expect(cells).toHaveLength(8);
    const last = cells.at(-1);
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(bottom);
    expect(after).toBeGreaterThanOrEqual(bottom);
  });

  it("make room for a table and a paragraph", async () => {
    const { bottom, lines, after } = await lay(`${table}${text("under")}`);
    const under = lines.at(-1);
    expect((under?.y ?? 0) + (under?.height ?? 0)).toBeLessThanOrEqual(bottom);
    expect(after).toBeGreaterThanOrEqual(bottom);
  });
});
