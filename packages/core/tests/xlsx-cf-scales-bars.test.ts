import { describe, expect, it } from "vitest";
import { drawXlsxGridCells } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-cf-eval.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { type PaintOp, parseFixtureWorkbook, recordingContext } from "./xlsx-workbook-fixture.js";

const column = (values: Array<number | string>) => values.map((v) => [v]);

function rule(type: string, body: string, sqref: string, attrs = ""): string {
  return `<conditionalFormatting sqref="${sqref}"><cfRule type="${type}" priority="1" ${attrs}>${body}</cfRule></conditionalFormatting>`;
}

async function parse(values: Array<number | string>, tail: string) {
  const wb = await parseFixtureWorkbook([{ name: "S", rows: column(values), tail }]);
  return { sheet: wb.sheets[0] as XlsxSheet, warnings: wb.warnings ?? [] };
}

/** Background colour of every row in column A. */
async function fills(values: number[], tail: string) {
  const { sheet } = await parse(values, tail);
  const map = buildConditionalFillMap(sheet);
  return values.map((_, r) => map.get(`${r}:0`)?.bgColor);
}

/** Paints column A. Cells are 104 x 20, so a full-length bar covers x 2..102. */
async function paint(values: number[], tail: string): Promise<PaintOp[][]> {
  const { sheet } = await parse(values, tail);
  const { ctx, ops } = recordingContext();
  const layout = {
    rowStart: 0,
    rowYs: values.map((_, r) => r * 20),
    colWidths: [104],
    hiddenCells: new Set<string>(),
    mergeByOrigin: new Map(),
  };
  drawXlsxGridCells(
    ctx,
    { ...sheet, showGridLines: false },
    layout as never,
    "sans-serif",
    buildConditionalFillMap(sheet),
    (r, c) => ({ x: c * 104, y: r * 20, w: 104, h: 20 }),
    104,
    () => 104,
  );
  return values.map((_, r) => ops.filter((o) => o.y >= r * 20 && o.y < (r + 1) * 20));
}

/** `[left, width, colour]` of the bar in each row; `null` when the row has none. */
async function bars(values: number[], tail: string) {
  const rows = await paint(values, tail);
  return rows.map((ops) => {
    const bar = ops.find((o) => o.op === "rect");
    return bar ? [Math.round(bar.x - 2), Math.round(bar.w), bar.color] : null;
  });
}

const scale = (cfvos: string, colors: string, sqref: string) =>
  rule("colorScale", `<colorScale>${cfvos}${colors}</colorScale>`, sqref);
const MIN_MAX = '<cfvo type="min"/><cfvo type="max"/>';
const BLACK_WHITE = '<color rgb="FF000000"/><color rgb="FFFFFFFF"/>';

describe("XLSX colour scales", () => {
  it("#2642: resolves theme colours and tints", async () => {
    const xml = scale(MIN_MAX, '<color theme="5"/><color theme="0" tint="-0.5"/>', "A1:A2");
    expect(await fills([1, 2], xml)).toEqual(["#ed7d31", "#808080"]);
  });

  it("#2643: puts the middle colour at the requested percentile", async () => {
    const xml = scale(
      '<cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/>',
      '<color rgb="FFFF0000"/><color rgb="FFFFFF00"/><color rgb="FF00FF00"/>',
      "A1:A10",
    );
    const got = await fills([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], xml);
    // Percentile 50 is 5.5: 5 sits 4/4.5 of the way to yellow, 6 just past it (0.5 of 94.5).
    expect(got[4]).toBe("#ffe300");
    expect(got[5]).toBe("#feff00");
  });

  it("#2643: reads percent ends as shares of the value range", async () => {
    const xml = scale(
      '<cfvo type="percent" val="10"/><cfvo type="percent" val="90"/>',
      BLACK_WHITE,
      "A1:A5",
    );
    expect(await fills([0, 10, 50, 90, 100], xml)).toEqual([
      "#000000",
      "#000000",
      "#808080",
      "#ffffff",
      "#ffffff",
    ]);
  });

  it("#2643: evaluates a formula end", async () => {
    const xml = scale(
      '<cfvo type="formula" val="$A$2+1"/><cfvo type="max"/>',
      BLACK_WHITE,
      "A1:A4",
    );
    expect(await fills([1, 2, 3, 5], xml)).toEqual(["#000000", "#000000", "#000000", "#ffffff"]);
  });

  it("#2643: warns when an end cannot be evaluated", async () => {
    const xml = scale(
      '<cfvo type="formula" val="FOO($A$2)"/><cfvo type="max"/>',
      BLACK_WHITE,
      "A1",
    );
    const { warnings } = await parse([1, 2], xml);
    expect(warnings).toContain(
      'Sheet "S": unsupported conditional formatting formula "FOO($A$2)".',
    );
  });
});

const bar = (attrs: string, extra = "", color = '<color rgb="FF0000FF"/>') =>
  rule("dataBar", `<dataBar ${attrs}>${MIN_MAX}${color}</dataBar>${extra}`, "A1:A3");

describe("XLSX data bars", () => {
  it("#2642: resolves the theme colour of a data bar", async () => {
    const got = await bars([0, 5, 10], bar("", "", '<color theme="5"/>'));
    expect(got[2]?.[2]).toBe("#ed7d31");
  });

  it("#2644: scales bars between minLength and maxLength", async () => {
    const got = await bars([0, 5, 10], bar('minLength="0" maxLength="50"'));
    expect(got).toEqual([null, [0, 25, "#0000ff"], [0, 50, "#0000ff"]]);
  });

  it("#2644: uses 10% and 90% when the lengths are left out", async () => {
    expect((await bars([0, 5, 10], bar(""))).map((b) => b?.[1])).toEqual([10, 50, 90]);
  });

  it('#2644: showValue="0" hides the number and keeps the bar', async () => {
    const rows = await paint([0, 5, 10], bar('showValue="0"'));
    expect(rows[2]?.map((o) => o.op)).toEqual(["rect"]);
    const shown = await paint([0, 5, 10], bar(""));
    expect(shown[2]?.some((o) => o.op === "text")).toBe(true);
  });
});

const ID = "{11111111-2222-3333-4444-555555555555}";
const X14_COLORS =
  '<x14:borderColor rgb="FF000080"/><x14:negativeFillColor rgb="FFFF0000"/><x14:negativeBorderColor rgb="FF800000"/><x14:axisColor rgb="FF111111"/>';
const AUTO = '<x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/>';

/** A base rule linked to its Excel 2010 counterpart. */
function bar2010(attrs: string, sqref = "A1:A3", cfvos = AUTO, colors = X14_COLORS): string {
  const link = `<extLst><ext xmlns:x14="x"><x14:id>${ID}</x14:id></ext></extLst>`;
  return (
    rule("dataBar", `<dataBar>${MIN_MAX}<color rgb="FF0000FF"/></dataBar>${link}`, sqref) +
    `<extLst><ext><x14:conditionalFormattings><x14:conditionalFormatting><x14:cfRule type="dataBar" id="${ID}"><x14:dataBar minLength="0" maxLength="100" ${attrs}>${cfvos}${colors}</x14:dataBar></x14:cfRule><xm:sqref>${sqref}</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst>`
  );
}

describe("XLSX Excel 2010 data bars", () => {
  it("#2645: grows negative bars left and positive bars right of the axis", async () => {
    const got = await bars([-5, 0, 5], bar2010('gradient="0"'));
    expect(got).toEqual([[0, 50, "#ff0000"], null, [50, 50, "#0000ff"]]);
  });

  it("#2645: places the automatic axis by the share of the negative side", async () => {
    const got = await bars([-2, 4, 8], bar2010('gradient="0"'));
    expect(got).toEqual([
      [0, 20, "#ff0000"],
      [20, 40, "#0000ff"],
      [20, 80, "#0000ff"],
    ]);
  });

  it("#2645: draws the axis line in its own colour", async () => {
    const rows = await paint([-5, 0, 5], bar2010('gradient="0"'));
    const line = rows[1]?.find((o) => o.op === "moveTo");
    expect([line?.x, line?.color]).toEqual([52, "#111111"]);
  });

  it("#2645: centres the axis when it is set to the middle", async () => {
    const got = await bars([-2, 4, 8], bar2010('gradient="0" axisPosition="middle"'));
    expect(got[2]).toEqual([50, 50, "#0000ff"]);
  });

  it("#2645: keeps every bar in one direction when there is no axis", async () => {
    const got = await bars([-5, 0, 5], bar2010('gradient="0" axisPosition="none"'));
    expect(got).toEqual([null, [0, 50, "#0000ff"], [0, 100, "#0000ff"]]);
  });

  it("#2645: mirrors right-to-left bars", async () => {
    const got = await bars([0, 5, 10], bar2010('gradient="0" direction="rightToLeft"'));
    expect(got).toEqual([null, [50, 50, "#0000ff"], [0, 100, "#0000ff"]]);
  });

  it("#2645: draws the border colour of each sign", async () => {
    const attrs = 'gradient="0" border="1" negativeBarBorderColorSameAsPositive="0"';
    const rows = await paint([-5, 0, 5], bar2010(attrs));
    const border = (r: number) => rows[r]?.find((o) => o.op === "strokeRect")?.color;
    expect([border(0), border(1), border(2)]).toEqual(["#800000", undefined, "#000080"]);
  });

  it("#2645: fades to a light tone away from the axis unless the fill is solid", async () => {
    const got = await bars([0, 5, 10], bar2010(""));
    expect(got[2]?.[2]).toMatch(/^gradient:#0000ff,#[ef][0-9a-f][ef][0-9a-f]ff$/);
  });

  it("#2645: uses the positive colour for negative bars when told to", async () => {
    const got = await bars([-5, 0, 5], bar2010('gradient="0" negativeBarColorSameAsPositive="1"'));
    expect(got[0]?.[2]).toBe("#0000ff");
  });

  it("#2645: reads numeric ends from xm:f", async () => {
    const ends =
      '<x14:cfvo type="num"><xm:f>0</xm:f></x14:cfvo><x14:cfvo type="num"><xm:f>20</xm:f></x14:cfvo>';
    const got = await bars([0, 5, 10], bar2010('gradient="0"', "A1:A3", ends));
    expect(got[2]).toEqual([0, 50, "#0000ff"]);
  });

  it("#2645: applies a rule stored only in the extension list", async () => {
    const tail = bar2010('gradient="0"', "A1:A3", AUTO, '<x14:fillColor rgb="FF00FF00"/>');
    const got = await bars([0, 5, 10], tail.slice(tail.indexOf("</conditionalFormatting>") + 24));
    expect(got[2]).toEqual([0, 100, "#00ff00"]);
  });
});
