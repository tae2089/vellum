import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX line height follows the named font, installed or not #3722", async ({ page }) => {
  const row = (label: string, family = "") => {
    const font = family ? `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>` : "";
    return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr>${font}<w:sz w:val="56"/></w:rPr><w:t>${label} first</w:t><w:br/><w:t>${label} last</w:t></w:r></w:p>`;
  };
  await recordTextPaint(page);
  await openTable(page, row("Default") + row("Arial", "Arial") + row("Malgun", "맑은 고딕"));
  const paint = await readTextPaint(page);
  const y = (name: string) => {
    const point = paint.find(({ text }) => text === name);
    expect(point, name).toBeDefined();
    return point?.y ?? 0;
  };
  const distance = (name: string) => y(`${name} last`) - y(`${name} first`);
  // Measured in Word: 1.15 of the size for Times New Roman and Arial, 1.73 for Malgun Gothic.
  expect(distance("Default")).toBeCloseTo(28 * 1.15, 0);
  expect(distance("Arial")).toBeCloseTo(28 * 1.15, 0);
  expect(distance("Malgun")).toBeCloseTo(28 * 1.73, 0);
});
