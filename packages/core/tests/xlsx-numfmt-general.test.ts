import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

const fmt = (value: number | string, code: string, date1904 = false) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]), date1904);
const general = (value: number | string) => formatXlsxNumber(String(value), undefined, new Map());

describe("XLSX General number display (#2496)", () => {
  it.each([
    ["123456789012", "1.23457E+11"],
    ["12345678901234567", "1.23457E+16"],
    ["-123456789012", "-1.23457E+11"],
    ["100000000000", "1E+11"],
    ["99999999999.5", "1E+11"],
    ["0.0000123456789", "1.23457E-05"],
    ["0.0000000001", "1E-10"],
  ])("switches %s to an exponent", (value, shown) => {
    expect(general(value)).toBe(shown);
  });

  it.each([
    ["12345678901", "12345678901"],
    ["-12345678901", "-12345678901"],
    ["1234567890.6", "1234567891"],
    ["1234567.891234", "1234567.891"],
    ["0.123456789012", "0.123456789"],
    ["0.00012345678", "0.000123457"],
    ["0.00001", "0.00001"],
    ["9.99999999999", "10"],
    ["0.1", "0.1"],
    ["1.5", "1.5"],
    ["0", "0"],
  ])("fits %s in eleven characters", (value, shown) => {
    expect(general(value)).toBe(shown);
  });

  it("applies to General inside a custom format but not to the text format", () => {
    expect(fmt("123456789012", 'General"원"')).toBe("1.23457E+11원");
    expect(fmt("123456789012", "@")).toBe("123456789012");
  });
});
