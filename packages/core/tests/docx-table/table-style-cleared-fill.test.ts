import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const style = (id: string, body: string, basedOn = "") =>
  `<w:style w:type="table" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}${body}</w:style>`;
const whole = (fill: string) => `<w:tblPr><w:shd w:val="clear" w:fill="${fill}"/></w:tblPr>`;
const first = (fill: string) =>
  `<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:fill="${fill}"/></w:tcPr></w:tblStylePr>`;

const { tableStyles } = parseStylesWithDefaults(
  `<w:styles>${style("A", whole("FF0000") + first("00FF00"))}${style("B", whole("auto"), "A")}${style("C", first("auto"), "A")}${style("D", "", "A")}</w:styles>`,
);
const fill = (id: string, row: number) => {
  const table = parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="${id}"/><w:tblLook w:firstRow="1" w:noVBand="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>`,
    () => [],
    tableStyles,
  );
  return table.rows[row]?.[0]?.shading;
};

describe("DOCX child table style clearing a fill (#3435)", () => {
  it("removes the parent's table fill", () => {
    expect(fill("B", 1)).toBeUndefined();
    expect(fill("D", 1)).toBe("#ff0000");
  });

  it("removes the parent's part fill, over the table fill too", () => {
    expect(fill("C", 0)).toBeUndefined();
    expect(fill("C", 1)).toBe("#ff0000");
    expect(fill("A", 0)).toBe("#00ff00");
  });
});
