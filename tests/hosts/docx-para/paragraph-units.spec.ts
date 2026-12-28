import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

const row = (text: string, props = "") =>
  `<w:p><w:pPr><w:rPr><w:sz w:val="36"/></w:rPr>${props}</w:pPr><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

test("DOCX applies hundredths of a character and a line #2545", async ({ page }, info) => {
  await recordTextPaint(page);
  await openTable(
    page,
    [
      row("Reference one"),
      row("Reference two"),
      row("First-line character indent", '<w:ind w:firstLineChars="200"/>'),
      row("Hanging character indent", '<w:ind w:hangingChars="200" w:hanging="0"/>'),
      row("Left character indent", '<w:ind w:leftChars="400"/>'),
      row("Before and after two lines", '<w:spacing w:beforeLines="200" w:afterLines="200"/>'),
      row("After spacing"),
    ].join(""),
  );
  const paint = await readTextPaint(page);
  const point = (text: string) => {
    const sample = paint.find((sample) => sample.text === text);
    expect(sample, text).toBeDefined();
    return sample ?? { x: 0, y: 0 };
  };
  const x = point("Reference one").x;
  expect(point("First-line character indent").x - x).toBeGreaterThan(20);
  expect(x - point("Hanging character indent").x).toBeGreaterThan(20);
  expect(point("Left character indent").x - x).toBeGreaterThan(45);
  const normal = point("Reference two").y - point("Reference one").y;
  expect(point("Before and after two lines").y - point("Left character indent").y).toBeGreaterThan(
    normal + 20,
  );
  expect(point("After spacing").y - point("Before and after two lines").y).toBeGreaterThan(
    normal + 20,
  );
  await captureTable(page, info, 2545);
});

test("DOCX applies automatic space above and below the paragraph #2546", async ({ page }, info) => {
  await recordTextPaint(page);
  const props = (setting = "") => `<w:spacing w:before="0" w:after="0" ${setting}/>`;
  await openTable(
    page,
    [
      row("Reference one", props()),
      row("Reference two", props()),
      row("Automatic before and after", props('w:beforeAutospacing="1" w:afterAutospacing="1"')),
      row("Following text", props()),
    ].join(""),
  );
  const paint = await readTextPaint(page);
  const y = (label: string) => {
    const point = paint.find(({ text }) => text === label);
    expect(point).toBeDefined();
    return point?.y ?? 0;
  };
  const normal = y("Reference two") - y("Reference one");
  expect(y("Automatic before and after") - y("Reference two")).toBeGreaterThan(normal + 7);
  expect(y("Following text") - y("Automatic before and after")).toBeGreaterThan(normal + 7);
  await captureTable(page, info, 2546);
});
