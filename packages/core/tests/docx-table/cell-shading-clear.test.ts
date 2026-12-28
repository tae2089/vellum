import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const { tableStyles } = parseStylesWithDefaults(
  '<w:style w:type="table" w:styleId="T"><w:tblPr><w:shd w:fill="000080"/></w:tblPr></w:style>',
);
const shading = (shd: string) =>
  parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tr><w:tc><w:tcPr>${shd}</w:tcPr></w:tc></w:tr></w:tbl>`,
    () => [],
    tableStyles,
  ).rows[0]?.[0]?.shading;

describe("DOCX cell shading cleared over a table style (#2776)", () => {
  it.each([
    '<w:shd w:val="clear" w:color="auto" w:fill="auto"/>',
    '<w:shd w:val="nil"/>',
    '<w:shd w:fill="none"/>',
  ])("paints nothing for %s", (shd) => {
    expect(shading(shd)).toBeUndefined();
  });

  it("still takes the style colour without cell shading", () => {
    expect(shading("")).toBe("#000080");
    expect(shading('<w:shd w:fill="FF0000"/>')).toBe("#ff0000");
  });
});
