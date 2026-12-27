import { describe, expect, it } from "vitest";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { parseFixtureWorkbook } from "./xlsx-workbook-fixture.js";

type Rows = Array<Array<number | string | null>>;

const COLORS =
  '<x14:colorSeries rgb="FF0000FF"/><x14:colorNegative rgb="FFFF0000"/><x14:colorAxis rgb="FF111111"/><x14:colorMarkers rgb="FF222222"/><x14:colorFirst rgb="FF333333"/><x14:colorLast rgb="FF444444"/><x14:colorHigh rgb="FF555555"/><x14:colorLow rgb="FF666666"/>';

function group(attrs: string, ref: string, colors = COLORS): string {
  return `<extLst><ext><x14:sparklineGroups><x14:sparklineGroup ${attrs}>${colors}<x14:sparklines><x14:sparkline><xm:f>${ref}</xm:f><xm:sqref>H1</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst>`;
}

async function sheetWith(rows: Rows, attrs: string, colors?: string, ref = "S!A1:E1") {
  const wb = await parseFixtureWorkbook([{ name: "S", rows, tail: group(attrs, ref, colors) }]);
  return wb.sheets[0] as XlsxSheet;
}

describe("XLSX sparkline data source", () => {
  it("#2623: reads the range from the sheet named in the reference", async () => {
    const wb = await parseFixtureWorkbook([
      { name: "S", rows: [[9, 9, 9]], tail: group("", "'자료 &amp; A'!$A$1:$C$1") },
      { name: "자료 &amp; A", rows: [[1, 2, 3]] },
    ]);
    expect(wb.sheets[0]?.sparklines?.[0]?.values).toEqual([1, 2, 3]);
  });

  it("#2632: resolves defined names, preferring the sheet-local one", async () => {
    const wb = await parseFixtureWorkbook(
      [
        { name: "S", rows: [[1, 2, 3]], tail: group("", "내이름") },
        { name: "T", rows: [[4, 5, 6]], tail: group("", "내이름") },
      ],
      '<definedName name="내이름">별칭</definedName><definedName name="별칭">S!$A$1:$C$1</definedName><definedName name="내이름" localSheetId="1">T!$A$1:$C$1</definedName>',
    );
    expect(wb.sheets.map((s) => s.sparklines?.[0]?.values)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect((wb.warnings ?? []).filter((w) => w.includes("sparkline"))).toEqual([]);
  });

  it.each([
    ["missing name", "없는이름", ""],
    [
      "circular name",
      "a_",
      '<definedName name="a_">b_</definedName><definedName name="b_">a_</definedName>',
    ],
    ["computed name", "calc", '<definedName name="calc">OFFSET(S!$A$1,0,0,1,3)</definedName>'],
    ["missing sheet", "없는시트!A1:C1", ""],
    ["hidden sheet", "H!A1:C1", ""],
    ["whole column", "S!A:A", ""],
    ["oversized range", "S!A1:XFD1048576", ""],
  ])("#2632: warns when the data range cannot be read (%s)", async (_label, ref, names) => {
    const wb = await parseFixtureWorkbook(
      [
        { name: "S", rows: [[1, 2, 3]], tail: group("", ref) },
        { name: "H", rows: [[1, 2, 3]], state: "hidden" },
      ],
      names,
    );
    expect(wb.sheets[0]?.sparklines?.[0]?.values).toEqual([]);
    expect((wb.warnings ?? []).filter((w) => w.includes("sparkline"))).toHaveLength(1);
  });

  it("#2625: keeps the slot of an empty cell but leaves out hidden columns", async () => {
    const sheet = await sheetWith([[1, null, 5, "", 2]], "");
    expect(sheet.sparklines?.[0]?.values).toEqual([1, null, 5, null, 2]);
    const wb = await parseFixtureWorkbook([
      {
        name: "S",
        cols: '<cols><col min="2" max="2" width="9" hidden="1"/></cols>',
        rows: [[1, 7, 5]],
        tail: group("", "S!A1:C1") + group('displayHidden="1"', "S!A1:C1"),
      },
    ]);
    expect(wb.sheets[0]?.sparklines?.map((s) => s.values)).toEqual([
      [1, 5],
      [1, 7, 5],
    ]);
  });

  it("#2627: resolves theme colours with tint", async () => {
    const colors = '<x14:colorSeries theme="5"/><x14:colorNegative theme="1" tint="0.5"/>';
    const sheet = await sheetWith([[1, -2]], 'negative="1"', colors, "S!A1:B1");
    expect(sheet.sparklines?.[0]).toMatchObject({ color: "#ed7d31", negativeColor: "#808080" });
  });
});
