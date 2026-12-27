import { describe, expect, it } from "vitest";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-cf-eval.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { parseFixtureWorkbook } from "./xlsx-workbook-fixture.js";

const column = (values: Array<number | string>) => values.map((v) => [v]);

function rule(type: string, body: string, sqref: string, attrs = ""): string {
  return `<conditionalFormatting sqref="${sqref}"><cfRule type="${type}" priority="1" ${attrs}>${body}</cfRule></conditionalFormatting>`;
}

async function parse(values: Array<number | string>, tail: string) {
  const wb = await parseFixtureWorkbook([{ name: "S", rows: column(values), tail }]);
  return { sheet: wb.sheets[0] as XlsxSheet, warnings: wb.warnings ?? [] };
}

const above = (formula: string, operator = "greaterThan") =>
  rule("cellIs", `<formula>${formula}</formula>`, "A2:A9", `operator="${operator}" dxfId="0"`);
const VALUES = ["head", 1, 2, 3, 4, 5, 6, 7, 8];

async function highlighted(tail: string) {
  const { sheet, warnings } = await parse(VALUES, tail);
  const map = buildConditionalFillMap(sheet);
  return { rows: VALUES.filter((_, r) => map.get(`${r}:0`)?.bgColor), warnings };
}

describe("XLSX cell value rules", () => {
  it("#2655: compares with the average of a range", async () => {
    const got = await highlighted(above("AVERAGE($A$2:$A$9)"));
    expect(got).toEqual({ rows: [5, 6, 7, 8], warnings: [] });
  });

  it.each([
    ["MAX($A$2:$A$9)-2", [7, 8]],
    ["min($A$2:$A$9, 0)+6", [7, 8]],
    ["SUM($A$2:$A$4)", [7, 8]],
    ["COUNT($A$1:$A$9)-1", [8]],
    ["AVERAGE(A2:A3)-0.5", [8]],
  ])("#2655: evaluates %s", async (formula, rows) => {
    expect((await highlighted(above(formula))).rows).toEqual(rows);
  });

  it("#2655: reports a threshold it cannot evaluate as a document warning", async () => {
    expect((await highlighted(above("STDEV($A$2:$A$9)"))).warnings).toEqual([
      'Sheet "S": unsupported conditional formatting formula "STDEV($A$2:$A$9)".',
    ]);
  });

  it("#2655: does not warn about text, logical or empty-cell thresholds", async () => {
    for (const f of ['"head"', "TRUE", "$Z$99"]) {
      expect((await highlighted(above(f, "equal"))).warnings).toEqual([]);
    }
  });

  it("#2655: stays fast when a relative range is huge", async () => {
    const values = Array.from({ length: 6000 }, (_, i) => i);
    const { sheet } = await parse(
      values,
      rule(
        "cellIs",
        "<formula>AVERAGE(A1:XFD1048576)</formula>",
        "A1:A6000",
        'operator="greaterThan" dxfId="0"',
      ),
    );
    const start = performance.now();
    buildConditionalFillMap(sheet);
    expect(performance.now() - start).toBeLessThan(1500);
    expect(sheet.warnings).toHaveLength(1);
  });
});
