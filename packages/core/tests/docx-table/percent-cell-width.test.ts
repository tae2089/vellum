import { describe, expect, it } from "vitest";
import { layoutRows, xmlTable } from "./layout-rows.js";

const cell = (w: string, type = "pct") =>
  `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="${type}"/></w:tcPr><w:p/></w:tc>`;
const widths = (cells: string, grid = [100, 100], tblPr = "") =>
  layoutRows(xmlTable(`<w:tr>${cells}</w:tr>`, grid, tblPr)).pages[0]?.cells.map((c) => c.width);

describe("DOCX percent cell widths (#3444)", () => {
  it("shares the table width in the stated proportion", () => {
    expect(widths(cell("1000") + cell("4000"))).toEqual([80, 320]);
    expect(widths(cell("20%") + cell("80%"))).toEqual([80, 320]);
    expect(
      widths(cell("1000") + cell("4000"), [100, 100], '<w:tblW w:w="2500" w:type="pct"/>'),
    ).toEqual([40, 160]);
  });

  it("leaves tables without them as they were", () => {
    expect(widths(cell("2000", "dxa") + cell("4000", "dxa"), [2000, 4000])).toEqual([100, 200]);
    expect(widths(cell("0", "auto") + cell("0", "auto"), [2000, 4000])).toEqual([100, 200]);
    // One percentage beside a fixed width: the grid decides.
    expect(widths(cell("1000") + cell("4000", "dxa"), [2000, 4000])).toEqual([100, 200]);
  });
});
