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
