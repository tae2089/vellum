import { expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

function formatted(value: string, code: string) {
  return formatXlsxNumber(value, 164, new Map([[164, code]]));
}
it("uses the requested time locale without changing quoted markers", () => {
  expect(formatted("0.75", "[$-412]AM/PM h:mm")).toBe("오후 6:00");
  expect(formatted("0.25", "[$-ko-KR]AM/PM h:mm")).toBe("오전 6:00");
  expect(formatted("0.75", "AM/PM h:mm")).toBe("PM 6:00");
});
it("renders DBNum1 numbers and Japanese era boundaries", () => {
  expect(formatted("1234", "[DBNum1][$-411]G/標準")).toBe("千二百三十四");
  expect(formatted("10001", "[DBNum1]0")).toBe("一万一");
  expect(formatted("43585", "[$-411]ggge")).toBe("平成31");
  expect(formatted("43586", "[$-411]ggge")).toBe("令和1");
  expect(formatted("45292", "e")).toBe("2024");
  expect(formatted("1234", "General")).toBe("1234");
});
