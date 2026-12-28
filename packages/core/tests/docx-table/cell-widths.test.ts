import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const tcW = (twips: number, type = "dxa") => `<w:tcW w:w="${twips}" w:type="${type}"/>`;
const widths = (cells: string, grid: number[]) =>
  layoutRows(xmlTable(`<w:tr>${cells}</w:tr>`, grid)).pages[0]?.cells.map((c) => c.width);
const sized = xmlCell("", tcW(1500)) + xmlCell("", tcW(4500)) + xmlCell("", tcW(2000));

describe("DOCX columns sized by cell widths (#2732)", () => {
  it.each([[[100, 100, 100]], [[3000, 3000, 3000]]])("follows tcW over grid %j", (grid) => {
    expect(widths(sized, grid)).toEqual([75, 225, 100]);
  });

  it("scales widths wider than the page", () => {
    const wide = xmlCell("", tcW(9000)) + xmlCell("", tcW(9000));
    expect(widths(wide, [100, 100])).toEqual([200, 200]);
  });

  it("splits placeholder grids evenly without cell widths", () => {
    expect(widths(xmlCell() + xmlCell(), [100, 100])).toEqual([200, 200]);
  });

  it("keeps the grid when a column has no usable cell width", () => {
    expect(widths(xmlCell("", tcW(1500)) + xmlCell("", tcW(50, "pct")), [2000, 4000])).toEqual([
      100, 200,
    ]);
  });
});
