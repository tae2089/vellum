import { expect, test } from "@playwright/test";
import { captureTable, paragraph } from "../docx-table-fixture";
import {
  definition,
  instance,
  item,
  openNumbering,
  readTextPaint,
  recordTextPaint,
} from "./paint-fixture";

test("DOCX list indent in inches equals its twip equivalent #2991", async ({ page }, info) => {
  const numbering = ['w:left="1440" w:hanging="360"', 'w:left="1in" w:hanging="0.25in"'].map(
    (ind, i) =>
      definition(i + 1, `<w:lvl w:ilvl="0"><w:pPr><w:ind ${ind}/></w:pPr></w:lvl>`) +
      instance(i + 1),
  );
  await recordTextPaint(page);
  await openNumbering(page, numbering.join(""), item(1, 0, "Twips") + item(2, 0, "Inches"));
  const paint = await readTextPaint(page);
  const twips = paint.find(({ text }) => text === "Twips");
  const inches = paint.find(({ text }) => text === "Inches");
  expect(twips).toBeDefined();
  expect(inches).toBeDefined();
  expect(Math.abs((twips?.x ?? 0) - (inches?.x ?? 0))).toBeLessThan(2);
  await captureTable(page, info, 2991);
});

test("DOCX list markers hang to the left of aligned text and continuation lines #2839", async ({
  page,
}, info) => {
  const numbering =
    definition(
      1,
      '<w:lvl w:ilvl="0"><w:start w:val="7"/><w:numFmt w:val="upperRoman"/><w:pPr><w:ind w:left="1440" w:hanging="1440"/></w:pPr></w:lvl>',
    ) + instance(1);
  const comparison =
    '<w:p><w:pPr><w:ind w:left="1440"/></w:pPr><w:r><w:t>Indented reference</w:t></w:r></w:p>';
  const first = item(1, 0, "First body line").replace(
    "</w:t>",
    "</w:t><w:br/><w:t>Continuation line</w:t>",
  );
  await recordTextPaint(page);
  await openNumbering(
    page,
    numbering,
    paragraph("Left margin") + comparison + first + item(1, 0, "Second item"),
  );
  const paint = await readTextPaint(page);
  const x = (label: string) => {
    const point = paint.find(({ text }) => text === label);
    expect(point, label).toBeDefined();
    return point?.x ?? 0;
  };
  for (const marker of ["VII.", "VIII."])
    expect(Math.abs(x(marker) - x("Left margin"))).toBeLessThan(2);
  for (const body of ["First body line", "Continuation line", "Second item"]) {
    expect(Math.abs(x(body) - x("Indented reference"))).toBeLessThan(2);
  }
  await captureTable(page, info, 2839);
});

test("DOCX aligns different digit-count markers by their right edge or center #2936", async ({
  page,
}, info) => {
  const groups = ["right", "center"].map(
    (align, i) =>
      definition(
        i + 1,
        `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:lvlJc w:val="${align}"/><w:pPr><w:ind w:left="900" w:hanging="500"/></w:pPr></w:lvl>`,
      ) + instance(i + 1),
  );
  const body = ["Right aligned", "Centered"]
    .flatMap((label, i) => [9, 10].map((n) => item(i + 1, 0, `${label} item ${n}`)))
    .join("");
  await recordTextPaint(page);
  await openNumbering(page, groups.join(""), body);
  const markers = (await readTextPaint(page))
    .filter(({ text }) => /^(9|10)\.$/.test(text))
    .slice(0, 4);
  expect(markers.map(({ text }) => text)).toEqual(["9.", "10.", "9.", "10."]);
  const anchor = (i: number, ratio: number) =>
    (markers[i]?.x ?? 0) + ratio * (markers[i]?.width ?? 0);
  expect(Math.abs(anchor(0, 1) - anchor(1, 1))).toBeLessThan(2);
  expect(Math.abs(anchor(2, 0.5) - anchor(3, 0.5))).toBeLessThan(2);
  expect((markers[1]?.x ?? 0) - (markers[0]?.x ?? 0)).toBeLessThan(-3);
  await captureTable(page, info, 2936);
});
