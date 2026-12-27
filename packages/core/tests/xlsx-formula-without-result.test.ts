import { describe, expect, it } from "vitest";
import { formulaResultWarnings } from "../src/adapters/xlsx/xlsx-formula-warnings.js";
import type { XlsxCell } from "../src/adapters/xlsx/xlsx-types.js";
import { parseFixtureWorkbook } from "./xlsx-workbook-fixture.js";

const about = (warnings: readonly string[] | undefined) =>
  (warnings ?? []).filter((w) => w.includes("no saved result"));

describe("XLSX formulas saved without a result (#2494, #2656)", () => {
  it("warns once per sheet with the number of blank formula cells", async () => {
    const wb = await parseFixtureWorkbook([
      {
        name: "Calc",
        sheetData: `<row r="1"><c r="A1"><v>2</v></c><c r="B1"><f>A1*2</f></c><c r="C1"><f>A1*3</f><v></v></c><c r="D1"><f>A1*4</f><v/></c></row>`,
      },
      { name: "Plain", rows: [[1, 2]] },
    ]);
    expect(about(wb.warnings)).toEqual([
      'Sheet "Calc": 3 formula cell(s) have no saved result and are shown blank. Recalculate and save the file in a spreadsheet app to see them.',
    ]);
    expect(wb.sheets[0]?.cells.get("0:1")?.value).toBe("");
  });

  it("does not warn when the saved result is zero, FALSE, an error or an empty text", async () => {
    const wb = await parseFixtureWorkbook([
      {
        name: "Calc",
        sheetData: `<row r="1"><c r="A1"><f>1-1</f><v>0</v></c><c r="B1" t="b"><f>1&gt;2</f><v>0</v></c><c r="C1" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="D1" t="str"><f>""</f><v></v></c><c r="E1" s="0"/></row>`,
      },
    ]);
    expect(about(wb.warnings)).toEqual([]);
  });

  it("does not warn when the sheet shows formulas instead of results", async () => {
    const wb = await parseFixtureWorkbook([
      { name: "Calc", sheetData: `<row r="1"><c r="A1"><f>1+1</f></c></row>` },
    ]);
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("no sheet");
    expect(formulaResultWarnings(sheet)).toHaveLength(1);
    expect(formulaResultWarnings({ ...sheet, showFormulas: true })).toEqual([]);
  });

  it("treats a text formula from the fast parser as stored, because only a result sets its type", () => {
    const cell = (col: number, rawType: XlsxCell["rawType"]): XlsxCell => ({
      row: 0,
      col,
      ref: `A${col}`,
      value: "",
      rawType,
      formula: "X1",
    });
    const cells = new Map([
      ["0:0", cell(0, "str")],
      ["0:1", cell(1, "n")],
    ]);
    const sheet = { name: "S", rows: 1, cols: 2, cells, merges: [], colWidths: new Map() };
    expect(about(formulaResultWarnings(sheet))).toHaveLength(1);
    expect(formulaResultWarnings(sheet)[0]).toContain("1 formula cell(s)");
  });
});
