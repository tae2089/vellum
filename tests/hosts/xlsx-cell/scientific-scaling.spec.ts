import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("XLSX scales scientific percentages and commas while preserving literals #4236", async ({
  page,
}, info) => {
  const cells = [
    { value: 0.12, format: "0.0E+00%", shown: "1.2E+01%" },
    { value: 0.12, format: '0.0E+00"%"', shown: "1.2E-01%" },
    { value: 1234, format: "0.0E+00,", shown: "1.2E+00" },
    { value: 1234, format: '0.0E+00,","', shown: "1.2E+00," },
  ];
  const actual = await drawNumbers(page, cells, 24);
  await captureSheet(page, info, 4236);
  const expected = await drawNumbers(
    page,
    cells.map(({ value, shown }) => ({ value, format: `"${shown}"` })),
    24,
  );
  expect(actual === expected).toBe(true);
});
