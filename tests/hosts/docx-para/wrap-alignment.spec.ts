import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX soft-wrapped text aligns with its unwrapped reference #2886", async ({ page }, info) => {
  const row = (align: string, wrapped: boolean) =>
    `<w:p><w:pPr><w:jc w:val="${align}"/><w:shd w:fill="DCE8F5"/></w:pPr><w:r><w:rPr><w:sz w:val="44"/></w:rPr><w:t>ALPHA BETA${wrapped ? " WIDEWORD" : ""}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    ["right", "center"].map((align) => row(align, true) + row(align, false)).join("") +
      '<w:sectPr><w:pgSz w:w="5000" w:h="9000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>',
  );
  const paint = await readTextPaint(page);
  const examples = paint.filter(({ text }) => text.trimEnd() === "ALPHA BETA").slice(0, 4);
  expect(examples.map(({ text }) => text)).toEqual([
    "ALPHA BETA ",
    "ALPHA BETA",
    "ALPHA BETA ",
    "ALPHA BETA",
  ]);
  expect(examples[0]?.x).toBeCloseTo(examples[1]?.x ?? 0);
  expect(examples[2]?.x).toBeCloseTo(examples[3]?.x ?? 0);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    // The PPTX fix for the same issue owns the unqualified evidence filename.
    await page.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2886-docx.png` });
  }
});

test("DOCX justifies a sparse line to the right margin #2883", async ({ page }, info) => {
  const row = (align: string, text: string) =>
    `<w:p><w:pPr><w:jc w:val="${align}"/><w:shd w:fill="DCE8F5"/></w:pPr><w:r><w:rPr><w:sz w:val="44"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    row("both", "ALPHA BETA WIDEWORD") +
      row("right", "BETA") +
      '<w:sectPr><w:pgSz w:w="5000" w:h="9000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>',
  );
  const paint = await readTextPaint(page);
  const ends = paint.filter(({ text }) => text === "BETA").slice(0, 2);
  expect(ends).toHaveLength(2);
  expect((ends[1]?.y ?? 0) - (ends[0]?.y ?? 0)).toBeGreaterThan(10);
  expect(Math.abs((ends[0]?.x ?? 0) - (ends[1]?.x ?? 0))).toBeLessThan(2);
  const finalWord = paint.find(({ text }) => text === "WIDEWORD");
  expect(finalWord).toBeDefined();
  expect(finalWord?.x ?? 0).toBeLessThan(ends[0]?.x ?? 0);
  await captureTable(page, info, 2883);
});
