import { describe, expect, it } from "vitest";
import { drawSheetSparklines } from "../src/adapters/xlsx/xlsx-objects.js";
import type { XlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { type PaintOp, parseFixtureWorkbook, recordingContext } from "./xlsx-workbook-fixture.js";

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

/** The sparkline cell H1 spans x 0..106 and y 0..46, so the plot area is 100 x 40 at (3, 3). */
const CELL = { top: 3, bottom: 43, left: 3, right: 103 };

function paint(sheet: XlsxSheet): PaintOp[] {
  const { ctx, ops } = recordingContext();
  const layout = {
    rowStart: 0,
    rowEnd: 1,
    colXs: Array(8).fill(0),
    colWidths: Array(8).fill(106),
    rowYs: [0],
    rowHeights: [46],
  } as unknown as XlsxGridLayout;
  drawSheetSparklines(ctx, sheet, layout);
  return ops;
}

async function bars(rows: Rows, attrs: string) {
  return paint(await sheetWith(rows, `type="column" ${attrs}`)).filter((o) => o.op === "rect");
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
    expect(sheet.sparklines?.[0]).toMatchObject({
      style: { color: "#ed7d31", negativeColor: "#808080" },
    });
  });
});

describe("XLSX column sparkline drawing", () => {
  it("#2622: draws every bar from one zero baseline inside the cell", async () => {
    const ops = await bars([[2, -9, 3, -8, 4]], "");
    const zero = CELL.top + (4 / 13) * 40;
    expect(ops).toHaveLength(5);
    for (const [i, o] of ops.entries()) {
      expect(o.y).toBeGreaterThanOrEqual(CELL.top - 0.01);
      expect(o.y + o.h).toBeLessThanOrEqual(CELL.bottom + 0.01);
      expect(i % 2 === 0 ? o.y + o.h : o.y).toBeCloseTo(zero, 3);
    }
    expect((ops[1]?.h ?? 0) / (ops[4]?.h ?? 1)).toBeCloseTo(9 / 4, 3);
  });

  it("#2625: leaves an empty slot blank", async () => {
    const ops = await bars([[1, null, 5, null, 2]], 'displayEmptyCellsAs="gap"');
    expect(ops.map((o) => o.x)).toEqual([3, 43, 83]);
  });

  it("#2626: colours negative points only when the group asks for it", async () => {
    expect((await bars([[2, -9]], "")).map((o) => o.color)).toEqual(["#0000ff", "#0000ff"]);
    expect((await bars([[2, -9]], 'negative="1"')).map((o) => o.color)).toEqual([
      "#0000ff",
      "#ff0000",
    ]);
  });

  it("#2626: colours the first, last, high and low bars", async () => {
    const ops = await bars([[3, 9, 4, 1, 5]], 'first="1" last="1" high="1" low="1"');
    expect(ops.map((o) => o.color)).toEqual([
      "#333333",
      "#555555",
      "#0000ff",
      "#666666",
      "#444444",
    ]);
  });

  it("#2628: scales bars to the fixed axis", async () => {
    const attrs = 'manualMin="0" manualMax="100" minAxisType="custom" maxAxisType="custom"';
    const ops = await bars([[20, 30, 10, 40, 25]], attrs);
    expect(ops.map((o) => Math.round(o.h))).toEqual([8, 12, 4, 16, 10]);
  });

  it("#2628: shares the group maximum when the axis type is group", async () => {
    const tail = group('type="column" maxAxisType="group"', "S!A1:B1").replace(
      "</x14:sparklines>",
      "<x14:sparkline><xm:f>S!A2:B2</xm:f><xm:sqref>H2</xm:sqref></x14:sparkline></x14:sparklines>",
    );
    const rows = [
      [5, 10],
      [50, 100],
    ];
    const wb = await parseFixtureWorkbook([{ name: "S", rows, tail }]);
    const ops = paint(wb.sheets[0] as XlsxSheet).filter((o) => o.op === "rect");
    expect(ops.map((o) => Math.round(o.h))).toEqual([2, 4]);
  });

  it("#2628: plots right to left", async () => {
    const ops = await bars([[1, 2, 3, 4, 5]], 'rightToLeft="1"');
    const byX = [...ops].sort((a, b) => a.x - b.x).map((o) => Math.round(o.h));
    expect(byX).toEqual([40, 32, 24, 16, 8]);
  });

  it("draws win/loss bars in equal halves and nothing for zero", async () => {
    const sheet = await sheetWith([[2, -9, 0]], 'type="stacked"', undefined, "S!A1:C1");
    const ops = paint(sheet).filter((o) => o.op === "rect");
    expect(ops).toHaveLength(2);
    expect(ops[0]?.h).toBe(ops[1]?.h);
    expect(ops[0]?.y).toBeLessThan(ops[1]?.y ?? 0);
  });
});

describe("XLSX line sparkline drawing", () => {
  const path = (ops: PaintOp[]) =>
    ops.filter((o) => o.op === "moveTo" || o.op === "lineTo").map((o) => [o.op, o.x, o.y]);

  it("#2625: breaks, zero-fills or bridges the line at empty cells", async () => {
    const rows: Rows = [[1, null, 5, 2, 1]];
    const gap = path(paint(await sheetWith(rows, 'displayEmptyCellsAs="gap"')));
    expect(gap.map((p) => p[0])).toEqual(["moveTo", "moveTo", "lineTo", "lineTo"]);
    const zero = path(paint(await sheetWith(rows, 'displayEmptyCellsAs="zero"')));
    expect(zero[1]).toEqual(["lineTo", 28, CELL.bottom]);
    const span = path(paint(await sheetWith(rows, 'displayEmptyCellsAs="span"')));
    expect(span.map((p) => p[1])).toEqual([3, 53, 78, 103]);
    expect(span.slice(1).every((p) => p[0] === "lineTo")).toBe(true);
  });

  it("#2625: keeps a value without neighbours visible", async () => {
    const ops = paint(await sheetWith([[1, null, 5, null, 2]], 'displayEmptyCellsAs="gap"'));
    expect(ops.filter((o) => o.op === "arc").map((o) => o.x)).toEqual([3, 53, 103]);
  });

  it("#2626: draws markers and highlighted points in their own colours", async () => {
    const rows: Rows = [[3, 9, 4, -1, 5]];
    const all = paint(await sheetWith(rows, 'markers="1" high="1" low="1" first="1" last="1"'));
    expect(all.filter((o) => o.op === "arc").map((o) => o.color)).toEqual([
      "#333333",
      "#555555",
      "#222222",
      "#666666",
      "#444444",
    ]);
    const plain = paint(await sheetWith(rows, ""));
    expect(plain.filter((o) => o.op === "arc")).toEqual([]);
    const negative = paint(await sheetWith(rows, 'negative="1"'));
    expect(negative.filter((o) => o.op === "arc").map((o) => o.color)).toEqual(["#ff0000"]);
  });

  it("#2628: draws the horizontal axis at zero and uses the line weight", async () => {
    const ops = paint(
      await sheetWith([[-5, 5]], 'displayXAxis="1" lineWeight="3"', undefined, "S!A1:B1"),
    );
    const strokes = ops.filter((o) => o.op === "stroke");
    expect(strokes.find((o) => o.color === "#0000ff")?.lineWidth).toBe(4);
    const axis = ops.filter((o) => o.op !== "stroke" && o.color === "#111111");
    expect(axis.map((o) => [o.x, o.y])).toEqual([
      [CELL.left, 23],
      [CELL.right, 23],
    ]);
    const positive = paint(await sheetWith([[4, 5]], 'displayXAxis="1"', undefined, "S!A1:B1"));
    expect(positive.filter((o) => o.color === "#111111")).toEqual([]);
  });
});
