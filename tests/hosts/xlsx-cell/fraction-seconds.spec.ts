import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

const seconds = (value: number) => value / 86_400;

test("#2838 fractional seconds are rounded and carry into seconds and minutes", async ({
  page: p,
}, info) => {
  const values = [seconds(10.368), seconds(59.97), seconds(0.999)];
  const formats = ["ss.00", "h:mm:ss.0", "mm:ss.0"];
  const actual = await drawNumbers(
    p,
    values.map((value, i) => ({ value, format: formats[i] ?? "" })),
  );
  await captureSheet(p, info, 2838);
  const expected = await drawNumbers(
    p,
    values.map((value, i) => ({ value, format: ['"10.37"', '"0:01:00.0"', '"00:01.0"'][i] ?? "" })),
  );
  expect(actual === expected).toBe(true);
});
