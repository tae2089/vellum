import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2829 DOCX nextColumn section starts in the next column", async ({ page: p }, info) => {
  const cols = '<w:cols w:num="2" w:space="720"/>';
  await openTable(
    p,
    `<w:p><w:pPr><w:sectPr>${cols}</w:sectPr></w:pPr><w:r><w:t>first</w:t></w:r></w:p><w:p><w:r><w:t>second</w:t></w:r></w:p><w:sectPr><w:type w:val="nextColumn"/>${cols}</w:sectPr>`,
  );
  const [first, second] = await spans(p);
  expect(second?.y).toBeCloseTo(first?.y ?? 0, 0);
  expect(second?.x).toBeGreaterThan(297);
  await captureTable(p, info, 2829);
});
