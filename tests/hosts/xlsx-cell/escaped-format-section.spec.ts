import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("XLSX shows escaped semicolons and the red parentheses for negatives #4230", async ({
  page,
}, info) => {
  const format = String.raw`0\;" kg";[Red](0)`;
  const actual = await drawNumbers(page, [
    { value: 2, format },
    { value: -2, format },
  ]);
  await captureSheet(page, info, 4230);

  const expected = await drawNumbers(page, [
    { value: 2, format: '0"; kg"' },
    { value: -2, format: "0;[Red](0)" },
  ]);
  expect(actual === expected).toBe(true);
});
