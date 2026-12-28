import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX line height does not depend on where or whether a font is named #3722", async ({
  page,
}) => {
  const row = (label: string, font = "") =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr>${font}<w:sz w:val="56"/></w:rPr><w:t>${label} first</w:t><w:br/><w:t>${label} last</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(page, row("Default") + row("Georgia", '<w:rFonts w:ascii="Georgia"/>'));
  const paint = await readTextPaint(page);
  const y = (name: string) => {
    const point = paint.find(({ text }) => text === name);
    expect(point, name).toBeDefined();
    return point?.y ?? 0;
  };
  const distance = (name: string) => y(`${name} last`) - y(`${name} first`);
  expect(distance("Default")).toBeCloseTo(28 * 1.45);
  expect(distance("Georgia")).toBeCloseTo(distance("Default"));
});
