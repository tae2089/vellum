import { expect, test } from "vitest";
import { formatNumValue } from "../../src/adapters/docx/docx-numbering.js";

test("#2808 letter numbering repeats the same letter after Z", () => {
  const values = [25, 26, 27, 28, 52, 53, 54];
  expect(values.map((n) => formatNumValue(n, "lowerLetter"))).toEqual([
    "y",
    "z",
    "aa",
    "bb",
    "zz",
    "aaa",
    "bbb",
  ]);
  expect(values.map((n) => formatNumValue(n, "upperLetter"))).toEqual([
    "Y",
    "Z",
    "AA",
    "BB",
    "ZZ",
    "AAA",
    "BBB",
  ]);
  expect(formatNumValue(1_000_000, "upperLetter")).toHaveLength(128);
});

test("#2805 Korean list formats distinguish native numbers, digits and counting", () => {
  const values = [1, 9, 10, 11, 12, 20, 21, 99];
  expect(values.map((n) => formatNumValue(n, "koreanLegal"))).toEqual([
    "하나",
    "아홉",
    "열",
    "열하나",
    "열둘",
    "스물",
    "스물하나",
    "아흔아홉",
  ]);
  expect(values.map((n) => formatNumValue(n, "koreanDigital"))).toEqual([
    "일",
    "구",
    "일영",
    "일일",
    "일이",
    "이영",
    "이일",
    "구구",
  ]);
  expect(values.map((n) => formatNumValue(n, "koreanCounting"))).toEqual([
    "일",
    "구",
    "십",
    "십일",
    "십이",
    "이십",
    "이십일",
    "구십구",
  ]);
  expect(formatNumValue(101, "koreanDigital")).toBe("일영일");
  expect(formatNumValue(0, "koreanDigital")).toBe("영");
  expect(formatNumValue(21, "koreanDigital2")).toBe("二一");
});
