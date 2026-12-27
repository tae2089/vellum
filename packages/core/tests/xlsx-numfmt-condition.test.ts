import { describe, expect, it } from "vitest";
import { formatXlsxNumber, formatXlsxNumberWithColor } from "../src/adapters/xlsx/xlsx-format.js";

const fmt = (value: number | string, code: string, date1904 = false) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]), date1904);

const shown = (value: number, code: string) =>
  formatXlsxNumberWithColor(String(value), 164, new Map([[164, code]]));

describe("XLSX conditions written after a color (#2733)", () => {
  const grade = '[Red][>=90]"우수 "0;[Blue][>=70]"보통 "0;"미달 "0';
  const pair = "[Red][<50]0.0;[Blue]0.0";

  it("picks the section whose condition matches", () => {
    const red = shown(95, grade);
    const blue = shown(75, grade);
    expect([red.text, blue.text]).toEqual(["우수 95", "보통 75"]);
    expect(shown(60, grade)).toEqual({ text: "미달 60" });
    expect(shown(20, pair)).toEqual({ text: "20.0", color: red.color });
    expect(shown(80, pair)).toEqual({ text: "80.0", color: blue.color });
  });

  it("gives the same result in either bracket order", () => {
    for (const value of [-5, 0, 20, 80]) {
      expect(shown(value, pair)).toEqual(shown(value, "[<50][Red]0.0;[Blue]0.0"));
    }
  });

  it.each([
    [5, "[Blue][>0]▲0;[Red][<0]▼0;0", "▲5"],
    [-5, "[Blue][>0]▲0;[Red][<0]▼0;0", "▼5"],
    [0, "[Blue][>0]▲0;[Red][<0]▼0;0", "0"],
    [-5, "[Blue][>0]0;[Red](0);0.0", "(5)"],
    [0, "[Blue][>0]0;[Red](0);0.0", "0.0"],
    [-5, "[Blue][>=0]0;[Red]▼0", "▼5"],
    [0, '0;[Red][<0]0;"zero"', "zero"],
    [-5, "[Red][>=90]0;[Blue]0", "-5"],
    [80, "[Red][<50]0;[Blue]0.0;0.00", "80.0"],
  ])("keeps sign and zero handling for %s with %s", (value, code, text) => {
    expect(fmt(value, code)).toBe(text);
  });

  it("does not read a condition from quoted text", () => {
    expect(fmt(5, '"[>9]"0;0')).toBe("[>9]5");
  });
});
