import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("XLSX DBNum1 applies to values and preserves literal text #4232", async ({ page }, info) => {
  const actual = await drawNumbers(
    page,
    [
      { value: 2, format: '0 "[DBNum1]"' },
      { value: 2, format: '[DBNum1]0 "100"' },
      { value: 45100, format: '[DBNum1][$-411]yyyy"年"m"月"d"日 100"' },
    ],
    32,
  );
  await captureSheet(page, info, 4232);

  const expected = await drawNumbers(
    page,
    [
      { value: 2, format: '0 "[DBNum1""]"' },
      { value: 2, format: '"二 100"' },
      { value: 45100, format: '"二千二十三年六月二十三日 100"' },
    ],
    32,
  );
  expect(actual === expected).toBe(true);
});
