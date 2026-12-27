import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const style = (type: string) =>
  `<w:style w:type="table" w:styleId="T"><w:tblStylePr w:type="${type}"><w:tcPr><w:shd w:fill="808080"/></w:tcPr></w:tblStylePr></w:style>`;

const shadings = (type: string, firstRow: string) => {
  const { tableStyles } = parseStylesWithDefaults(style(type));
  const rows = "<w:tr><w:tc/></w:tr>".repeat(5);
  const table = parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook w:firstRow="${firstRow}" w:noHBand="0"/></w:tblPr>${rows}</w:tbl>`,
    () => [],
    tableStyles,
  );
  return table.rows.map((row) => Boolean(row[0]?.shading));
};

describe("DOCX horizontal banding (#2486)", () => {
  it.each(["band1Horz", "band1H"])("shades odd body rows for %s", (type) => {
    expect(shadings(type, "1")).toEqual([false, true, false, true, false]);
  });

  it("starts the first band at the top row without a header row", () => {
    expect(shadings("band1Horz", "0")).toEqual([true, false, true, false, true]);
  });
});
