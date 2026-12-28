import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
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
