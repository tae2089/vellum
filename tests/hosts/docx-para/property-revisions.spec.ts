import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, paragraph, table } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX displays current formatting rather than tracked previous formatting #2671", async ({
  page,
}, info) => {
  const changed =
    '<w:p><w:pPr><w:pPrChange w:id="1"><w:pPr><w:jc w:val="right"/><w:ind w:left="3000"/><w:shd w:fill="FFFF00"/></w:pPr></w:pPrChange></w:pPr><w:r><w:rPr><w:b/><w:rPrChange w:id="2"><w:rPr><w:color w:val="FF0000"/><w:sz w:val="120"/></w:rPr></w:rPrChange></w:rPr><w:t>Current bold text</w:t></w:r></w:p>';
  const oldCell =
    '<w:tcPrChange w:id="3"><w:tcPr><w:vMerge/><w:gridSpan w:val="2"/></w:tcPr></w:tcPrChange>';
  const oldTable =
    '<w:tblPrChange w:id="4"><w:tblPr><w:jc w:val="right"/></w:tblPr></w:tblPrChange>';
  await recordTextPaint(page);
  await openTable(
    page,
    paragraph("Left reference") +
      changed +
      table(`<w:tr>${cell("First cell", oldCell)}${cell("Second cell")}</w:tr>`, oldTable),
  );
  const paint = await readTextPaint(page);
  const reference = paint.find(({ text }) => text === "Left reference");
  const actual = paint.find(({ text }) => text === "Current bold text");
  expect(reference).toBeDefined();
  expect(actual?.font).toMatch(/(?:700|bold).*10px/);
  expect(actual?.color).not.toBe("#ff0000");
  expect(Math.abs((actual?.x ?? 0) - (reference?.x ?? 0))).toBeLessThan(2);
  expect(paint.some(({ text }) => text === "First cell")).toBe(true);
  expect(paint.some(({ text }) => text === "Second cell")).toBe(true);
  await captureTable(page, info, 2671);
});
