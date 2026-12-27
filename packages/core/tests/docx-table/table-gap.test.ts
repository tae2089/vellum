import { describe, expect, it } from "vitest";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

describe("DOCX space after a table (#2847)", () => {
  it("ends the table exactly at its last row", () => {
    const table = parseDocxTable(
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr><w:tc/></w:tr></w:tbl>',
      () => [],
    );
    let y = 100;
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
      recordLines: () => {},
      layoutParagraph: () => ({ lines: [], totalHeight: 0 }),
    });
    expect(y).toBe(140);
  });
});
