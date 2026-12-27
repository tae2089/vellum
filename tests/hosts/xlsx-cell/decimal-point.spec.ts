import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("#2844 the decimal point written in 0.### stays after a whole number", async ({
  page: p,
}, info) => {
  const actual = await drawNumbers(
    p,
    [1, 0, 1.5].map((value) => ({ value, format: "0.###" })),
  );
  await captureSheet(p, info, 2844);
  const expected = await drawNumbers(p, [
    { value: 1, format: '"1."' },
    { value: 0, format: '"0."' },
    { value: 1.5, format: '"1.5"' },
  ]);
  expect(actual === expected).toBe(true);
});
