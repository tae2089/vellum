import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const part = (type: string, fill: string) =>
  `<w:tblStylePr w:type="${type}"><w:tcPr><w:shd w:fill="${fill}"/></w:tcPr></w:tblStylePr>`;
const style = (id: string, body: string) =>
  `<w:style w:type="table" w:styleId="${id}">${body}</w:style>`;
const { tableStyles } = parseStylesWithDefaults(
  style(
    "Cols",
    `<w:tblPr><w:tblStyleColBandSize w:val="2"/></w:tblPr>${part("band1Vert", "000001")}${part("band2Vert", "000002")}`,
  ) +
    style(
      "Rows",
      `<w:tblPr><w:tblStyleRowBandSize w:val="2"/></w:tblPr>${part("band1Horz", "000003")}${part("band2Horz", "000004")}`,
    ) +
    style("Child", '<w:basedOn w:val="Cols"/>'),
);

function grid(styleId: string, look: string) {
  const rows = `<w:tr>${"<w:tc/>".repeat(6)}</w:tr>`.repeat(6);
  const table = parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="${styleId}"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${"<w:gridCol/>".repeat(6)}</w:tblGrid>${rows}</w:tbl>`,
    () => [],
    tableStyles,
  );
  return table.rows.map((row) => row.map((cell) => cell.shading?.at(-1) ?? "-").join(""));
}

describe("DOCX table style column bands, even bands and band size (#2893)", () => {
  it.each(["Cols", "Child"])("alternates two-column bands of %s", (id) => {
    expect(grid(id, 'w:noVBand="0"')[0]).toBe("112211");
    expect(grid(id, 'w:firstColumn="1" w:noVBand="0"')[0]).toBe("-11221");
    expect(grid(id, 'w:noVBand="1"')[0]).toBe("------");
    expect(grid(id, 'w:val="0000"')[0]).toBe("112211");
  });

  it("alternates two-row bands after the header row", () => {
    const column = grid("Rows", 'w:firstRow="1" w:noHBand="0"').map((row) => row[0]);
    expect(column.join("")).toBe("-33443");
  });
});
