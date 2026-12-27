import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

const fmt = (value: number | string, code: string, date1904 = false) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]), date1904);
describe("XLSX insignificant zeros under # (#2818)", () => {
  it.each([
    [0.4, "#,###", ""],
    [0.4, "#", ""],
    [0, "#,###", ""],
    [-0.4, "#,###", "-"],
    [0.5, "#", "1"],
    [0.4, '#,###"원"', "원"],
    [400, "#,", ""],
    [0.004, "#%", "%"],
    [0.47, "#.##", ".47"],
    [0.5, "#,###.00", ".50"],
    [0, "#.00", ".00"],
    [0.4, "0", "0"],
    [0.4, "#,##0", "0"],
    [0.5, "#,##0.00", "0.50"],
    [1234, "#,###", "1,234"],
  ])("formats %s with %s", (value, code, shown) => {
    expect(fmt(value, code)).toBe(shown);
  });
});
