import { describe, expect, it } from "vitest";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const edges = (names: string[], val: string, color: string) =>
  names.map((n) => `<w:${n} w:val="${val}" w:sz="8" w:color="${color}"/>`).join("");
const all = ["top", "left", "bottom", "right", "insideH", "insideV"];
const exception =
  `<w:tblPrEx><w:tblBorders>${edges(["top", "bottom"], "double", "FF0000")}${edges(["left", "right", "insideV"], "nil", "auto")}</w:tblBorders>` +
  '<w:tblCellMar><w:left w:w="400" w:type="dxa"/></w:tblCellMar><w:shd w:fill="00FF00"/></w:tblPrEx>';
const row = (ex = "") => `<w:tr>${ex}<w:tc/><w:tc/></w:tr>`;

describe("DOCX table property exceptions on a row (#2762)", () => {
  const table = parseDocxTable(
    `<w:tbl><w:tblPr><w:tblBorders>${edges(all, "single", "000000")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>${row()}${row(exception)}${row()}</w:tbl>`,
    () => [],
  );
  const colors = (r: number) => {
    const b = table.rows[r]?.[0]?.borders;
    return [b?.top?.color, b?.bottom?.color, b?.left?.style, b?.right?.style];
  };

  it("replaces borders, margins and fill in that row only", () => {
    expect(colors(1)).toEqual(["#ff0000", "#ff0000", "nil", "nil"]);
    expect(table.rows[1]?.[0]).toMatchObject({ shading: "#00ff00", margins: { left: 20 } });
    expect(table.rows[0]?.[0]?.shading).toBeUndefined();
    expect(table.rows[2]?.[0]?.margins).toBeUndefined();
  });

  it("keeps the exception's line style", () => {
    expect(table.rows[1]?.[0]?.borders?.top?.style).toBe("double");
  });

  it("shares the exception's edges with the neighbouring rows", () => {
    expect(colors(0)).toEqual(["#000000", "#ff0000", "single", "single"]);
    expect(colors(2)).toEqual(["#ff0000", "#000000", "single", "single"]);
  });
});
