import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const row = (ex = "") => `<w:tr>${ex ? `<w:tblPrEx>${ex}</w:tblPrEx>` : ""}${xmlCell("a")}</w:tr>`;
const boxes = (rows: string, tblPr = "") =>
  layoutRows(xmlTable(rows, [2000], tblPr)).pages[0]?.cells.map((c) => [c.x, c.width]);

describe("DOCX row exceptions that move a row (#3436)", () => {
  it("aligns, indents and spaces only its row", () => {
    expect(boxes(row() + row('<w:jc w:val="right"/>') + row())).toEqual([
      [0, 100],
      [300, 100],
      [0, 100],
    ]);
    expect(boxes(row() + row('<w:tblInd w:w="1440" w:type="dxa"/>'))).toEqual([
      [0, 100],
      [72, 100],
    ]);
    expect(boxes(row() + row('<w:tblCellSpacing w:w="200" w:type="dxa"/>'))).toEqual([
      [0, 100],
      [5, 90],
    ]);
  });

  it("leaves other exceptions and ordinary rows where they are", () => {
    const shaded = '<w:shd w:fill="FF0000"/>';
    expect(boxes(row() + row(shaded), '<w:jc w:val="center"/>')).toEqual([
      [150, 100],
      [150, 100],
    ]);
  });
});
