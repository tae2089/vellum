import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("XLSX displays mixed-case meridiem codes at midnight, noon and evening #4233", async ({
  page,
}, info) => {
  const values = [0, 0.5, 0.75];
  const actual = await drawNumbers(
    page,
    values.map((value) => ({ value, format: "h:mm Am/Pm" })),
    21,
  );
  await captureSheet(page, info, 4233);
  const expected = await drawNumbers(
    page,
    values.map((value) => ({ value, format: "h:mm AM/PM" })),
    21,
  );
  expect(actual === expected).toBe(true);
});
