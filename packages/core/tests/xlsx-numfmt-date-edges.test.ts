import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

const fmt = (value: number | string, code: string, date1904 = false) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]), date1904);
describe("XLSX date serial edges (#2713)", () => {
  it.each([
    [-1, "yyyy-mm-dd", "####"],
    [-0.5, "h:mm", "####"],
    [-1.5, "[h]:mm", "####"],
    [0, "yyyy-mm-dd", "1900-01-00"],
    [0, "m/d/yy", "1/0/00"],
    [0, "h:mm", "0:00"],
    [0.5, "yyyy-mm-dd hh:mm", "1900-01-00 12:00"],
    [1, "yyyy-mm-dd", "1900-01-01"],
    [59, "yyyy-mm-dd", "1900-02-28"],
    [59.75, "yyyy-mm-dd hh:mm", "1900-02-28 18:00"],
    [60, "yyyy-mm-dd", "1900-02-29"],
    [60.25, "mmm d hh:mm", "Feb 29 06:00"],
    [61, "yyyy-mm-dd", "1900-03-01"],
    [45292, "yyyy-mm-dd", "2024-01-01"],
  ])("1900 system: %s with %s", (serial, code, shown) => {
    expect(fmt(serial, code)).toBe(shown);
  });

  it("uses Excel's weekdays before the fake leap day", () => {
    expect([0, 1, 59, 60, 61].map((serial) => fmt(serial, "ddd"))).toEqual([
      "Sat",
      "Sun",
      "Tue",
      "Wed",
      "Thu",
    ]);
  });

  it.each([
    [0, "yyyy-mm-dd", "1904-01-01"],
    [60, "yyyy-mm-dd", "1904-03-01"],
    [-1, "yyyy-mm-dd", "-1904-01-02"],
    [-1.5, "[h]:mm", "-36:00"],
    [-1, "yyyy-mm-dd;(yyyy-mm-dd)", "(1904-01-02)"],
  ])("1904 system: %s with %s", (serial, code, shown) => {
    expect(fmt(serial, code, true)).toBe(shown);
  });

  it("keeps a literal negative section", () => {
    expect(fmt(-1, 'yyyy-mm-dd;"없음"')).toBe("없음");
  });
});

describe("XLSX elapsed time token boundaries (#4231)", () => {
  it.each([
    [45100, 'yyyy-mm-dd "[h]"', "2023-06-23 [h]"],
    [2, '0 "[h]"', "2 [h]"],
    [2, String.raw`0 \[\h\]`, "2 [h]"],
    [1.5, "[h]:mm:ss", "36:00:00"],
    [1.5, "[M]", "2160"],
    [1.5, "[ss]", "129600"],
    [1.5, '[h] "[m]"', "36 [m]"],
  ])("shows %s with %s", (value, code, shown) => {
    expect(fmt(value, code)).toBe(shown);
  });
});

describe("XLSX calendar upper bound (#4234)", () => {
  it.each([
    { date1904: false, nextDay: 2_958_466 },
    { date1904: true, nextDay: 2_957_004 },
  ])("bounds the displayed date with date1904=$date1904", ({ date1904, nextDay }) => {
    expect(fmt(nextDay - 1, "yyyy-mm-dd", date1904)).toBe("9999-12-31");
    expect(fmt(nextDay - 0.75 / 86_400, "yyyy-mm-dd hh:mm:ss", date1904)).toBe(
      "9999-12-31 23:59:59",
    );
    expect(fmt(nextDay - 0.001 / 86_400, "yyyy-mm-dd hh:mm:ss.000", date1904)).toBe(
      "9999-12-31 23:59:59.999",
    );
    expect(fmt(nextDay - 0.000_125 / 86_400, "yyyy-mm-dd hh:mm:ss.000", date1904)).toBe("####");
    expect(fmt(nextDay - 0.000_001, "yyyy-mm-dd hh:mm:ss", date1904)).toBe("####");
    expect(fmt(nextDay, "yyyy-mm-dd", date1904)).toBe("####");
  });

  it("keeps the range marker unsigned and elapsed times independent of the calendar", () => {
    expect(fmt(-2_957_004, "yyyy-mm-dd", true)).toBe("####");
    expect(fmt(2_957_004, "[h]", true)).toBe("70968096");
  });
});
