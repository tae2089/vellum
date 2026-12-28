import { describe, expect, it } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

/** The one laid line of a one-cell table whose paragraph lays `height` for a 10pt run. */
function cellLine(height: number, tcPr = "") {
  const table = parseDocxTable(
    `<w:tbl><w:tr><w:tc><w:tcPr>${tcPr}</w:tcPr><w:p/></w:tc></w:tr></w:tbl>`,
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
  const style = { ...DEFAULT_RUN_STYLE, fontSize: 10 };
  let y = 0;
  const lines: LayoutLine[] = [];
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
      lines: [
        {
          x,
          y: top,
          width: 10,
          height,
          align: "left",
          runs: [{ text: "a", x: 0, width: 10, style }],
        },
      ],
      totalHeight: height,
    }),
  });
  return { top: lines[0]?.y, height: lines[0]?.height, row: y };
}

describe("DOCX cell line leading (#2848)", () => {
  it("splits it above and below without changing the row height", () => {
    expect(cellLine(14.5)).toEqual({ top: 2.25, height: 12.25, row: 14.5 });
    expect(cellLine(29)).toEqual({ top: 2.25, height: 26.75, row: 29 });
  });

  it("adds explicit margins and leaves a line no taller than its font", () => {
    const margins = '<w:tcMar><w:top w:w="100"/><w:bottom w:w="100"/></w:tcMar>';
    expect(cellLine(14.5, margins)).toEqual({ top: 7.25, height: 12.25, row: 24.5 });
    expect(cellLine(6)).toEqual({ top: 0, height: 6, row: 6 });
  });
});
