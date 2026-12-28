import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { openDocxParts, readTextPaint, recordTextPaint } from "./paint-fixture";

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

test("DOCX zero character indents preserve absolute or list positions #3365", async ({ page }) => {
  const style = '<w:pStyle w:val="Wide"/>';
  const zero = '<w:ind w:leftChars="0" w:firstLineChars="0"/>';
  const absolute = '<w:ind w:leftChars="0" w:firstLineChars="0" w:left="720" w:firstLine="360"/>';
  const list = '<w:numPr><w:numId w:val="1"/></w:numPr>';
  const joined = [
    row("Base"),
    row("Inherited", style),
    row("Absolute", `${style}${absolute}`),
    row("List with zero", `${style}${list}${zero}`),
    row("List reference", list),
  ].join("");
  await recordTextPaint(page);
  await openDocxParts(page, joined, {
    "word/styles.xml":
      '<w:styles><w:style w:type="paragraph" w:styleId="Wide"><w:pPr><w:ind w:leftChars="400" w:firstLineChars="200"/></w:pPr></w:style></w:styles>',
    "word/numbering.xml":
      '<w:numbering><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  });
  const paint = await readTextPaint(page);
  const x = (label: string) => {
    const p = paint.find(({ text }) => text === label);
    expect(p, label).toBeDefined();
    return p?.x ?? 0;
  };
  expect(x("Inherited") - x("Base")).toBeGreaterThan(55);
  expect(x("Absolute") - x("Base")).toBeCloseTo(54);
  expect(x("List with zero")).toBeCloseTo(x("List reference"));
});

test("DOCX paragraph style and direct relative indentation and spacing match #3365", async ({
  page,
}) => {
  const props = '<w:ind w:leftChars="200"/><w:spacing w:beforeLines="150" w:afterAutospacing="1"/>';
  const control = '<w:spacing w:before="0" w:after="0"/>';
  await recordTextPaint(page);
  await openDocxParts(
    page,
    [
      row("Top A", control),
      row("Styled", '<w:pStyle w:val="Child"/>'),
      row("Bottom A", control),
      row("Top B", control),
      row("Direct", props),
      row("Bottom B", control),
    ].join(""),
    {
      "word/styles.xml": `<w:styles><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${props}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    },
  );
  const paint = await readTextPaint(page);
  const point = (name: string) => {
    const p = paint.find(({ text }) => text === name);
    expect(p, name).toBeDefined();
    return p ?? { x: 0, y: 0 };
  };
  expect(point("Styled").x - point("Top A").x).toBeGreaterThan(20);
  expect(Math.abs(point("Styled").x - point("Direct").x)).toBeLessThan(2);
  expect(
    Math.abs(point("Styled").y - point("Top A").y - (point("Direct").y - point("Top B").y)),
  ).toBeLessThan(2);
  expect(
    Math.abs(point("Bottom A").y - point("Styled").y - (point("Bottom B").y - point("Direct").y)),
  ).toBeLessThan(2);
});
