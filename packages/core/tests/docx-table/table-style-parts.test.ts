import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const part = (type: string, fill: string) =>
  `<w:tblStylePr w:type="${type}"><w:tcPr><w:shd w:fill="${fill}"/></w:tcPr></w:tblStylePr>`;
const parts = [
  ["band1Horz", "000001"],
  ["firstRow", "000002"],
  ["lastRow", "000003"],
  ["firstCol", "000004"],
  ["lastCol", "000005"],
  ["nwCell", "000006"],
  ["neCell", "000007"],
  ["swCell", "000008"],
  ["seCell", "000009"],
];
const { tableStyles } = parseStylesWithDefaults(
  `<w:style w:type="table" w:styleId="Base">${parts.map(([t, f]) => part(t ?? "", f ?? "")).join("")}</w:style>` +
    '<w:style w:type="table" w:styleId="T"><w:basedOn w:val="Base"/></w:style>',
);

/** Fill digits of a 4x3 grid. */
function grid(look: string) {
  const rows = "<w:tr><w:tc/><w:tc/><w:tc/></w:tr>".repeat(4);
  const table = parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook ${look}/></w:tblPr><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>${rows}</w:tbl>`,
    () => [],
    tableStyles,
  );
  return table.rows.map((row) => row.map((cell) => cell.shading?.at(-1) ?? "-").join(""));
}

describe("DOCX table style edge rows, columns and corners (#2487)", () => {
  it("applies every region that tblLook turns on", () => {
    const look = 'w:firstRow="1" w:lastRow="1" w:firstColumn="1" w:lastColumn="1" w:noHBand="0"';
    expect(grid(look)).toEqual(["627", "415", "4-5", "839"]);
  });

  it("reads the legacy bit mask", () => {
    expect(grid('w:val="01E0"')).toEqual(["627", "415", "4-5", "839"]);
    expect(grid('w:val="0200"')).toEqual(["---", "---", "---", "---"]);
  });

  it("leaves regions that are off alone", () => {
    const look = 'w:firstRow="0" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="1"';
    expect(grid(look)).toEqual(["4--", "4--", "4--", "4--"]);
  });
});
