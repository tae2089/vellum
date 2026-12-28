import { describe, expect, it } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

/** Line tops of a two-row table whose 10pt lines sit in 60pt exact rows. */
function tops(first: string, second = "") {
  const cell = (tcPr: string) => `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p/></w:tc>`;
  const row = (tcPr: string) =>
    `<w:tr><w:trPr><w:trHeight w:val="1200" w:hRule="exact"/></w:trPr>${cell(tcPr)}</w:tr>`;
  const table = parseDocxTable(`<w:tbl>${row(first)}${row(second)}</w:tbl>`, () => [
    {
      kind: "paragraph",
      runs: [],
      headingLevel: null,
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
    },
  ]);
  const lines: LayoutLine[] = [];
  let y = 0;
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: 400,
    marginTop: 0,
    bottomLimit: 800,
    getY: () => y,
    setY: (next) => {
      y = next;
    },
    newPage: () => {},
    pushCell: () => {},
    recordLines: (added) => lines.push(...added),
    layoutParagraph: (_, x, top) => ({
      lines: [{ x, y: top, width: 10, height: 10, align: "left", runs: [] }],
      totalHeight: 10,
    }),
  });
  return lines.map((line) => line.y);
}

describe("DOCX cell vertical alignment (#2554)", () => {
  it("centres and bottom-aligns content in a taller row", () => {
    expect(tops('<w:vAlign w:val="center"/>', '<w:vAlign w:val="bottom"/>')).toEqual([25, 110]);
    expect(tops('<w:vAlign w:val="top"/>')).toEqual([0, 60]);
  });

  it("aligns over the whole vertically merged height", () => {
    const owner = '<w:vMerge w:val="restart"/><w:vAlign w:val="center"/>';
    expect(tops(owner, "<w:vMerge/>")).toEqual([55]);
  });
});
