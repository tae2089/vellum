import { expect, test } from "vitest";
import { layoutDocxTable } from "../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../src/adapters/docx/docx-table-parser.js";

test.each(["2500", "50%"])(
  "DOCX table width %s scales and centers the grid within the text area #2418",
  (value) => {
    const table = parseDocxTable(
      `<w:tbl><w:tblPr><w:tblW w:w="${value}" w:type="pct"/><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc/><w:tc/></w:tr></w:tbl>`,
      () => [],
    );
    const boxes: number[][] = [];
    layoutDocxTable(table, {
      startX: 20,
      contentWidth: 400,
      marginTop: 10,
      bottomLimit: 500,
      getY: () => 10,
      setY: () => {},
      newPage: () => {},
      pushCell: (c) => boxes.push([c.x, c.width]),
      recordLines: () => {},
      layoutParagraph: () => ({ lines: [], totalHeight: 0 }),
    });
    expect(boxes).toEqual([
      [120, 50],
      [170, 150],
    ]);
  },
);
