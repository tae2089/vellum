import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("XLSX distinguishes literal brackets from elapsed time in number formats #4231", async ({
  page,
}, info) => {
  const actual = await drawNumbers(
    page,
    [
      { value: 45100, format: 'yyyy-mm-dd "[h]"' },
      { value: 2, format: '0 "[h]"' },
      { value: 1.5, format: "[h]:mm:ss" },
    ],
    24,
  );
  await captureSheet(page, info, 4231);

  const expected = await drawNumbers(
    page,
    [
      { value: 45100, format: '"2023-06-23 [h]"' },
      { value: 2, format: '"2 [h]"' },
      { value: 1.5, format: '"36:00:00"' },
    ],
    24,
  );
  expect(actual === expected).toBe(true);
});
