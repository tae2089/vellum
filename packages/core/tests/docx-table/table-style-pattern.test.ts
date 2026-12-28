import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const shd = (val: string) => `<w:shd w:val="${val}" w:color="FF0000" w:fill="FFFFFF"/>`;
const { tableStyles } = parseStylesWithDefaults(
  `<w:styles><w:style w:type="table" w:styleId="T"><w:tblStylePr w:type="firstRow"><w:tcPr>${shd("pct25")}</w:tcPr></w:tblStylePr></w:style></w:styles>`,
);
const patterns = (tcPr = "") => {
  const cell = `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p/></w:tc>`;
  return parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook w:firstRow="1" w:noVBand="1"/></w:tblPr><w:tr>${cell}</w:tr><w:tr>${cell}</w:tr></w:tbl>`,
    () => [],
    tableStyles,
  ).rows.map((row) => row[0]?.shadingPattern);
};

describe("DOCX table style shading patterns (#3714)", () => {
  it("reach the cells of their region only", () => {
    expect(patterns()).toEqual([{ pattern: "pct25", color: "#ff0000" }, undefined]);
  });

  it("give way to the cell's own shading", () => {
    expect(patterns(shd("clear"))).toEqual([undefined, undefined]);
    expect(patterns(shd("pct50"))[0]?.pattern).toBe("pct50");
  });
});
