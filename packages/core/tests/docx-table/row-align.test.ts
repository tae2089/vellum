import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const row = (jc: string) =>
  `<w:tr><w:trPr>${jc ? `<w:jc w:val="${jc}"/>` : ""}</w:trPr>${xmlCell()}</w:tr>`;
const left = (rows: string, tblPr = "") =>
  layoutRows(xmlTable(rows, [2000], tblPr)).pages[0]?.cells.map((cell) => cell.x);

describe("DOCX row alignment (#2854)", () => {
  it("places each row by its own w:jc", () => {
    expect(left(row("") + row("center") + row("right") + row("end"))).toEqual([0, 150, 300, 300]);
  });

  it("lets a row override the table alignment", () => {
    expect(left(row("") + row("left"), '<w:jc w:val="center"/>')).toEqual([150, 0]);
  });
});
