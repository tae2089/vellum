import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import {
  parseRunStyle,
  parseSectPr,
  parseTabStops,
  readTwipsAttr,
} from "../../src/adapters/docx/docx-xml.js";

describe("DOCX ST_UniversalMeasure lengths (#2693)", () => {
  it.each([
    ["1in", 72],
    ["2.54cm", 72],
    ["25.4mm", 72],
    ["72pt", 72],
    ["6pc", 72],
    ["6pi", 72],
    ["-0.5in", -36],
    ["1440", 72],
  ])("reads %s as %s points", (raw, points) => {
    expect(readTwipsAttr(`<w:ind w:left="${raw}"/>`, "w:ind", "w:left", 0)).toBeCloseTo(points);
  });

  it("applies units to run sizes, styles, tabs and page setup", () => {
    expect(parseRunStyle('<w:sz w:val="20pt"/>').fontSize).toBe(20);
    const { styles } = parseStylesWithDefaults(
      `<w:style w:type="paragraph" w:styleId="S"><w:rPr><w:sz w:val="20pt"/><w:position w:val="3pt"/></w:rPr><w:pPr><w:ind w:left="1in"/><w:spacing w:before="24pt"/></w:pPr></w:style>`,
    );
    expect(styles.get("S")).toMatchObject({
      fontSize: 20,
      positionPt: 3,
      indentLeft: 72,
      spaceBefore: 24,
    });
    expect(parseTabStops('<w:tabs><w:tab w:val="left" w:pos="1in"/></w:tabs>')?.[0]?.posPt).toBe(
      72,
    );
    const setup = parseSectPr(
      '<w:sectPr><w:pgSz w:w="8in" w:h="10in"/><w:pgMar w:left="1in"/></w:sectPr>',
    );
    expect([setup.widthPt, setup.heightPt, setup.marginLeft]).toEqual([576, 720, 72]);
  });

  it("applies units to table grid, indent, margins and row height", () => {
    const table = parseDocxTable(
      '<w:tbl><w:tblPr><w:tblInd w:w="0.5in" w:type="dxa"/><w:tblCellMar><w:left w:w="10pt" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2in"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1in"/></w:trPr><w:tc/></w:tr></w:tbl>',
      () => [],
    );
    expect(table.colWidths).toEqual([144]);
    expect(table.indentPt).toBe(36);
    expect(table.rowHeights?.[0]?.heightPt).toBe(72);
    expect(table.rows[0]?.[0]?.margins?.left).toBe(10);
  });
});
