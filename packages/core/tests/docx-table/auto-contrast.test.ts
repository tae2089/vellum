import { describe, expect, it } from "vitest";
import { createParagraphFromMeta } from "../../src/adapters/docx/docx-style-props.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import { DEFAULT_RUN_STYLE, type DocxRun } from "../../src/adapters/docx/docx-types.js";

const run = (style: Partial<typeof DEFAULT_RUN_STYLE> = {}): DocxRun => ({
  text: "a",
  style: { ...DEFAULT_RUN_STYLE, ...style },
});
const paragraph = (runs: DocxRun[], shading?: string) =>
  createParagraphFromMeta(
    runs,
    {
      headingLevel: null,
      align: "left",
      indentLeft: 0,
      firstLineIndent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      defaultFontSize: 11,
      ...(shading ? { shading } : {}),
    },
    true,
  );
const colors = (runs: DocxRun[]) => runs.map((r) => r.style.color);

describe("DOCX automatic text colour on dark backgrounds (#2570)", () => {
  it.each(["#000000", "#1f1f1f", "#000080"])("is white on %s", (fill) => {
    expect(colors(paragraph([run()], fill).runs)).toEqual(["#ffffff"]);
  });

  it("stays dark on light fills, and explicit colours stay", () => {
    expect(colors(paragraph([run()], "#ffff00").runs)).toEqual(["#111827"]);
    expect(colors(paragraph([run({ color: "#000000" })], "#000000").runs)).toEqual(["#000000"]);
  });

  it("looks at the run's own highlight or shading first", () => {
    const marked = paragraph([run({ highlight: "#fef08a" }), run({ shading: "#000000" })]);
    expect(colors(marked.runs)).toEqual(["#111827", "#ffffff"]);
    expect(colors(paragraph([run({ highlight: "#fef08a" })], "#000000").runs)).toEqual(["#111827"]);
  });

  it("follows the cell fill unless the paragraph has its own", () => {
    const table = parseDocxTable(
      '<w:tbl><w:tr><w:tc><w:tcPr><w:shd w:fill="000000"/></w:tcPr><w:p/><w:p/></w:tc></w:tr></w:tbl>',
      (() => {
        let n = 0;
        return () => [paragraph([run()], n++ ? "#ffffff" : undefined)];
      })(),
    );
    const cell = table.rows[0]?.[0];
    expect(cell?.paragraphs.map((p) => p.runs[0]?.style.color)).toEqual(["#ffffff", "#111827"]);
  });
});
