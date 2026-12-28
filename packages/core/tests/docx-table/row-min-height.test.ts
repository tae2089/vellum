import { describe, expect, it } from "vitest";
import type { LayoutCell } from "../../src/adapters/docx/docx-layout-types.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

/** Row heights of a one-column table whose cells each hold one line of `lineHeight`. */
function heights(rows: string, lineHeight: number) {
  const table = parseDocxTable(
    `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`,
    () => [
      {
        kind: "paragraph",
        runs: [],
        headingLevel: null,
        align: "left",
        indentLeft: 0,
        spaceBefore: 0,
        spaceAfter: 0,
      },
    ],
  );
  const cells: LayoutCell[] = [];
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
    pushCell: (cell) => cells.push(cell),
    recordLines: () => {},
    layoutParagraph: () => ({ lines: [], totalHeight: lineHeight }),
  });
  return cells.map((cell) => cell.height);
}

const row = (trPr = "", tcPr = "") =>
  `<w:tr><w:trPr>${trPr}</w:trPr><w:tc><w:tcPr>${tcPr}</w:tcPr><w:p/></w:tc></w:tr>`;

describe("DOCX small table rows (#2848)", () => {
  it("fits rows to their content without a 22pt floor or default top and bottom margins", () => {
    expect(heights(row() + row('<w:trHeight w:val="100"/>'), 8)).toEqual([8, 8]);
    expect(heights(row('<w:trHeight w:val="200"/>'), 3)).toEqual([10]);
  });

  it("keeps explicit cell margins", () => {
    const margins = '<w:tcMar><w:top w:w="40"/><w:bottom w:w="60"/></w:tcMar>';
    expect(heights(row("", margins), 8)).toEqual([13]);
  });

  it("gives a row without any own content one default line", () => {
    const merged = '<w:vMerge w:val="continue"/>';
    const [owner] = heights(row("", '<w:vMerge w:val="restart"/>') + row("", merged), 8);
    expect(owner).toBeGreaterThan(20);
  });
});
