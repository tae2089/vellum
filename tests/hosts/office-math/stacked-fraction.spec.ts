import { expect, test } from "@playwright/test";
import { inkLines, openDocx } from "../docx-table/docx-open";

test("DOCX a fraction is stacked and stays searchable as one line #3406", async ({ page: p }) => {
  const r = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;
  const math = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:f><m:num>${r("aaaaaa")}</m:num><m:den>${r("bbbbbb")}</m:den></m:f></m:oMath>`;
  const canvas = await openDocx(p, `<w:p>${math}</w:p><w:p><w:r><w:t>below</w:t></w:r></w:p>`);
  // Numerator, bar with denominator and the next paragraph: more bands than the two lines.
  await expect.poll(async () => (await inkLines(canvas)).length).toBeGreaterThanOrEqual(3);
  const bands = await inkLines(canvas);
  const [numerator] = bands;
  // Stacked, the formula is narrower than "(aaaaaa/bbbbbb)" on one line, about 80pt.
  expect((numerator?.right ?? 999) - (numerator?.left ?? 0)).toBeLessThan(50);
  const last = bands.at(-1);
  expect(last?.top ?? 0).toBeGreaterThan(bands.at(-2)?.bottom ?? 999);
});
