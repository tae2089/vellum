import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../../src/adapters/xlsx/xlsx-format.js";

const format = (code: string, value = 45000) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]));

describe("#2898 era and year codes next to month and day codes", () => {
  it("formats the date instead of showing the code", () => {
    expect(format('[$-411]ggge"年"m"月"d"日"')).toBe("令和5年3月15日");
    expect(format('[$-411]ggg e"年"')).toBe("令和 5年");
    expect(format("m/d/e")).toBe("3/15/2023");
    expect(format("[$-411]ge.m.d")).toBe("R5.3.15");
    expect(format('e"년" m"월"')).toBe("2023년 3월");
  });
  it("leaves scientific and literal formats as numbers", () => {
    expect(format("0.00E+00")).toBe("4.50E+04");
    expect(format("General")).toBe("45000");
    expect(format('General" d"')).toBe("45000 d");
    expect(format('"Yes"')).toBe("Yes");
  });
});
