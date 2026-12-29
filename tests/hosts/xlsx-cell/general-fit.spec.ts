import { expect, type Page, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

// The digits that fit depend on the font, so accept each length Excel would choose from.
const CASES = [
  { value: 1.23456789012, texts: ["1.23457", "1.2346", "1.235", "1.23"] },
  { value: 0.00001234, texts: ["1.23E-05", "1.2E-05", "1E-05"] },
  { value: 123456789, texts: ["1.23E+08", "1.2E+08", "1E+08"] },
];

const draw = (p: Page, value: number, format: string) => drawNumbers(p, [{ value, format }], 7);

test("#2923 General numbers shorten to fit a narrow column", async ({ page: p }, info) => {
  // It opens the page some fifteen times, once for each length a number could be shortened to.
  test.slow();
  await drawNumbers(
    p,
    CASES.map(({ value }) => ({ value, format: "General" })),
    7,
  );
  await captureSheet(p, info, 2923);
  for (const { value, texts } of CASES) {
    const actual = await draw(p, value, "General");
    let match: string | undefined;
    for (const text of texts) if ((await draw(p, value, `"${text}"`)) === actual) match ??= text;
    expect(match, `${value}`).toBeDefined();
  }
});
