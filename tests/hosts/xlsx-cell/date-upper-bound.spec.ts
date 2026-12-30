import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

for (const { date1904, nextDay } of [
  { date1904: false, nextDay: 2_958_466 },
  { date1904: true, nextDay: 2_957_004 },
]) {
  test(`XLSX calendar caps years after rendering for date1904=${date1904} #4234`, async ({
    page,
  }, info) => {
    const actual = await drawNumbers(
      page,
      [
        { value: nextDay - 1, format: "yyyy-mm-dd" },
        { value: nextDay - 0.000_001, format: "yyyy-mm-dd hh:mm:ss" },
        { value: nextDay, format: "yyyy-mm-dd" },
      ],
      32,
      date1904,
    );
    if (date1904) await captureSheet(page, info, 4234);
    const expected = await drawNumbers(
      page,
      [
        { value: nextDay - 1, format: '"9999-12-31"' },
        { value: nextDay - 0.000_001, format: '"####"' },
        { value: nextDay, format: '"####"' },
      ],
      32,
      date1904,
    );
    expect(actual === expected).toBe(true);
  });
}
