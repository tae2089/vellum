import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import type { DocxStyleDef } from "../../src/adapters/docx/docx-types.js";

const { tableStyles } = parseStylesWithDefaults(
  '<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="111111"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:styleId="Red"><w:rPr><w:color w:val="FF0000"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Red"/></w:style>' +
    '<w:style w:type="table" w:styleId="T"><w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr></w:tblStylePr></w:style>',
);

/** The override the table hands to the paragraph parser for one first-row paragraph. */
function override(pPr: string) {
  let seen: Partial<DocxStyleDef> | undefined;
  parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tr><w:tc><w:p><w:pPr>${pPr}</w:pPr></w:p></w:tc></w:tr></w:tbl>`,
    (_, style) => {
      seen = style;
      return [];
    },
    tableStyles,
  );
  return seen;
}

describe("DOCX paragraph style over table style (#2777)", () => {
  it.each(["Red", "Child"])("keeps the colour of paragraph style %s", (id) => {
    expect(override(`<w:pStyle w:val="${id}"/>`)).toEqual({ bold: true });
  });

  it("applies the table colour over document defaults", () => {
    expect(override("")).toEqual({ bold: true, color: "#ffffff" });
  });
});
