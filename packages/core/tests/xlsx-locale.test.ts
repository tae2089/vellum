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

it("uses DBNum1 only for generated numbers", () => {
  expect(formatted("2", '0 "[DBNum1]"')).toBe("2 [DBNum1]");
  expect(formatted("2", String.raw`0 \[DBNum\1\]`)).toBe("2 [DBNum1]");
  expect(formatted("2", '[DBNum1]0 "100"')).toBe("二 100");
  expect(formatted("2", '[dbnum1]"A1:"General "G/標準 100"')).toBe("A1:二 G/標準 100");
  expect(formatted("123", '[DBNum1]0"-42-"00')).toBe("一-42-二十三");
  expect(formatted("1.5", '[DBNum1]# ?/?" 100"')).toBe("一 一/二 100");
  expect(formatted("45100", '[DBNum1][$-411]yyyy"年"m"月"d"日 100"')).toBe(
    "二千二十三年六月二十三日 100",
  );
  expect(formatted("1.5", '[DBNum1][h]:mm:ss" 100"')).toBe("三十六:〇:〇 100");
});

it.each([
  ["0", "h:mm Am/Pm", "12:00 AM"],
  ["0.5", "h:mm aM/PM", "12:00 PM"],
  ["0.75", "h:mm Am/Pm", "6:00 PM"],
  ["0.75", "h:mm AM/pm", "6:00 PM"],
  ["0.75", "h:mm am/pm", "6:00 pm"],
  ["0.75", "h:mm a/P", "6:00 P"],
  ["0.75", "h:mm a/p", "6:00 p"],
  ["0.75", "[$-412]h:mm Am/Pm", "6:00 오후"],
  ["0.75", 'h:mm "Am/Pm"', "18:00 Am/Pm"],
])("formats %s using meridiem pattern %s", (value, code, expected) => {
  expect(formatted(value, code)).toBe(expected);
});
