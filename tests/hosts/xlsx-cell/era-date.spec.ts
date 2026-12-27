import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("#2898 era and year codes before month and day show the date", async ({ page: p }, info) => {
  const formats = ['[$-411]ggge"年"m"月"d"日"', '[$-411]ggg e"年"', "m/d/e"];
  const actual = await drawNumbers(
    p,
    formats.map((format) => ({ value: 45000, format })),
    24,
  );
  await captureSheet(p, info, 2898);
  const expected = await drawNumbers(
    p,
    ['"令和5年3月15日"', '"令和 5年"', '"3/15/2023"'].map((format) => ({ value: 45000, format })),
    24,
  );
  expect(actual === expected).toBe(true);
});
