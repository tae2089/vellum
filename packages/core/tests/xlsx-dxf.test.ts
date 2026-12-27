import { expect, test } from "vitest";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-cf-eval.js";
import { conditionalCell } from "../src/adapters/xlsx/xlsx-cf-style.js";
import { parseXlsxStyles } from "../src/adapters/xlsx/xlsx-format.js";
import type { XlsxCell, XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

test("combines differential borders by side and applies the first matching flag and number format #2397", () => {
  const { dxfs } = parseXlsxStyles(`<styleSheet><dxfs>
  <dxf><font><i/><u val="none"/></font><border><left style="double"/></border><numFmt numFmtId="166" formatCode="0.00%"/></dxf>
  <dxf><font><strike/><u/></font><border><left style="thin"/><top style="thick"/></border><numFmt numFmtId="1"/></dxf>
  </dxfs></styleSheet>`);
  const base: XlsxCell = {
    rawType: "n",
    row: 0,
    col: 0,
    ref: "A1",
    value: "0.8",
    rawNumericValue: 0.75,
    underline: true,
  };
  const sheet: XlsxSheet = {
    name: "Sheet",
    rows: 1,
    cols: 1,
    merges: [],
    colWidths: new Map(),
    cells: new Map([["0:0", base]]),
    dxfs,
    conditionalRules: [1, 0].map((dxfId) => ({
      priority: dxfId + 1,
      dxfId,
      type: "cellIs",
      operator: "greaterThan",
      sqref: "A1",
      formulas: ["0"],
      colors: [],
    })),
  };
  const cf = buildConditionalFillMap(sheet).get("0:0");
  expect(cf?.borders).toEqual({ left: { style: "double" }, top: { style: "thick" } });
  expect(conditionalCell(base, cf)).toMatchObject({
    value: "75.00%",
    italic: true,
    underline: false,
    strike: true,
  });
  expect(base).toMatchObject({ value: "0.8", rawNumericValue: 0.75, underline: true });
});

test("differential number formats honor the workbook epoch and format limits #2397", () => {
  const { dxfs } = parseXlsxStyles(`<styleSheet><dxfs>
    <dxf><numFmt numFmtId="170" formatCode="yyyy-mm-dd"/></dxf>
    <dxf><numFmt numFmtId="171" formatCode="${"0".repeat(500)}"/></dxf>
  </dxfs></styleSheet>`);
  const base: XlsxCell = {
    rawType: "n",
    row: 0,
    col: 0,
    ref: "A1",
    value: "1",
    rawNumericValue: 1,
  };
  expect(conditionalCell(base, dxfs?.[0], true)?.value).toBe("1904-01-02");
  expect(dxfs?.[1]?.numFmt).toBeUndefined();
});
