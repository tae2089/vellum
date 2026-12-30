import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

const fmt = (value: number | string, code: string, date1904 = false) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]), date1904);
describe("XLSX percent placement (#2712)", () => {
  it.each([
    [0.5, '0" "%', "50 %"],
    [0.123, "0.0\\ %", "12.3 %"],
    [0.5, "0 %", "50 %"],
    [-0.5, "0 %", "-50 %"],
    [-0.5, "0 %;(0 %)", "(50 %)"],
    [0, "0 %", "0 %"],
    [0.5, "%0", "%50"],
    [0.5, "0%", "50%"],
    [0.5, '0%" 달성"', "50% 달성"],
    [0.285, "0.0%", "28.5%"],
    [12.5, "#,##0%", "1,250%"],
    [50, '0"%"', "50%"],
    [0.5, "0%%", "5000%%"],
  ])("formats %s with %s", (value, code, shown) => {
    expect(fmt(value, code)).toBe(shown);
  });
});

describe("XLSX scientific scaling (#4236)", () => {
  it.each([
    [0.12, "0.0E+00%", "1.2E+01%"],
    [0.12, '0.0E+00"%"', "1.2E-01%"],
    [0.12, String.raw`0.0E+00\%`, "1.2E-01%"],
    [0.12, "0.0E+00", "1.2E-01"],
    [0.12, "%0.0E+00,", "%1.2E-02"],
    [1234, "0.0E+00,", "1.2E+00"],
    [1234, '0.0E+00,","', "1.2E+00,"],
    [1234, '0.0E+00","', "1.2E+03,"],
    [1_234_000_000, "##0.0,,E-000", "1.2E003"],
    [-0.12, "0.0E+00%;(0.0E+00%)", "(1.2E+01%)"],
    [1e308, "0.0E+00%", "1.0E+310%"],
    [0, "0.0E+00%", "0.0E+00%"],
    [0.12, '[DBNum1]0.0E+00% "100"', "一.二E+一% 100"],
    [1234, '[DBNum1]0.0E+00,","', "一.二E+〇,"],
  ])("formats %s with %s", (value, code, shown) => {
    expect(fmt(value, code)).toBe(shown);
  });
});
