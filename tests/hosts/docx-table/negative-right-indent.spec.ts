import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const long = "MMMM ".repeat(40);
const para = (pPr: string) =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t xml:space="preserve">${long}</w:t></w:r></w:p>`;

test("DOCX negative right indent widens the paragraph past the margin #2856", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(p, para("") + para('<w:ind w:right="-800"/>'));
  await captureTable(p, info, 2856);
  const lines = await inkLines(canvas);
  const right = Math.max(...lines.map((line) => line.right));
  // The body ends at 595 - 54; only the indented paragraph may cross it.
  expect(lines[0].right).toBeLessThan(543);
  expect(right).toBeGreaterThan(552);
  expect(right).toBeLessThan(583);
});
