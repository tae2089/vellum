import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const para = (rPr: string) =>
  `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/>${rPr}</w:rPr><w:t>שלום עולם</w:t></w:r></w:p>`;

test("DOCX right-to-left text uses its complex-script size and weight #2600", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(
    p,
    para("") + para('<w:szCs w:val="48"/>') + para('<w:sz w:val="48"/><w:b/>') + para("<w:bCs/>"),
  );
  await captureTable(p, info, 2600);
  const [plain, large, latinOnly, bold] = await inkLines(canvas);
  const height = (line: { top: number; bottom: number }) => line.bottom - line.top;
  expect(height(large)).toBeGreaterThan(height(plain) * 1.6);
  expect(Math.abs(height(latinOnly) - height(plain))).toBeLessThan(2);
  expect(bold.count).toBeGreaterThan(latinOnly.count * 1.1);
});
