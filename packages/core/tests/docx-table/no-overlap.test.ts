import { describe, expect, it } from "vitest";
import type { LayoutCell } from "../../src/adapters/docx/docx-layout.js";
import { collectFloatRectsFromCells } from "../../src/adapters/docx/docx-table-float.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

/** Tops and lefts of two 100pt wide floating tables laid on one page. */
function place(overlap: string, secondX: number) {
  const cells: LayoutCell[] = [];
  for (const x of [0, secondX]) {
    const table = parseDocxTable(
      `<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:vertAnchor="margin" w:tblpX="${x}" w:tblpY="200"/>${overlap}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="400"/></w:trPr><w:tc/></w:tr></w:tbl>`,
      () => [],
    );
    layoutDocxTable(table, {
      startX: 0,
      contentWidth: 400,
      marginTop: 0,
      bottomLimit: 800,
      getY: () => 0,
      setY: () => {},
      newPage: () => {},
      pushCell: (cell) => cells.push(cell),
      recordLines: () => {},
      floatRects: () => collectFloatRectsFromCells(cells),
      layoutParagraph: () => ({ lines: [], totalHeight: 0 }),
    });
  }
  return cells.map((cell) => [cell.x, cell.y]);
}

describe("DOCX floating tables that may not overlap (#2894)", () => {
  const never = '<w:tblOverlap w:val="never"/>';

  it("moves the second table beside the first, where there is room (#3415)", () => {
    const [first, second] = place(never, 600);
    expect(first).toEqual([0, 10]);
    // 100pt wide, 6pt of text padding and the same gap after it.
    expect(second).toEqual([112, 10]);
  });

  it("leaves tables apart, or allowed to overlap, where they are", () => {
    expect(place(never, 2600)[1]).toEqual([130, 10]);
    expect(place("", 600)[1]).toEqual([30, 10]);
  });
});
