import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

const fmt = (value: number | string, code: string, date1904 = false) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]), date1904);
describe("XLSX date names in the format's language (#2786)", () => {
  it.each([
    ["[$-412]mmmm d dddd", "3월 15 수요일"],
    ["[$-411]yyyy mmmm dddd", "2023 3月 水曜日"],
    ["[$-40C]dddd d mmmm", "mercredi 15 mars"],
    ["[$-ko-KR]dddd", "수요일"],
    ["[$-de-DE]dddd, d. mmmm yyyy", "Mittwoch, 15. März 2023"],
    ["[$-1010411]dddd", "水曜日"],
    ["[$-804]dddd", "星期三"],
    ["[$-40C]mmmmm", "m"],
    ["[$-411]aaa aaaa", "水 水曜日"],
    ["[$-FC19]d mmmm yyyy", "15 марта 2023"],
    ["[$-409]mmmm d dddd", "March 15 Wednesday"],
    ["[$-F800]dddd, mmmm dd, yyyy", "Wednesday, March 15, 2023"],
    ["[$-zz-ZZ]mmmm", "March"],
    ["[$-x-sysdate]mmmm", "March"],
    ["mmmm mmm ddd aaa", "March Mar Wed 수"],
    ["[$-40C]yyyy-mm-dd", "2023-03-15"],
  ])("%s", (code, shown) => {
    expect(fmt(45000, code)).toBe(shown);
  });

  it("names the 1900 edge dates", () => {
    expect(fmt(60, "[$-412]mmmm d dddd")).toBe("2월 29 수요일");
    expect(fmt(0, "[$-412]mmmm d dddd")).toBe("1월 0 토요일");
  });
});
