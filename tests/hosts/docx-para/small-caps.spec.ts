import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX small caps shrink only lowercase letters #2599", async ({ page }, info) => {
  const row = (small: boolean) =>
    `<w:p><w:r><w:rPr><w:sz w:val="40"/>${small ? "<w:smallCaps/>" : ""}</w:rPr><w:t>한글 abc ABC 123</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(page, row(true) + row(false));
  const paint = await readTextPaint(page);
  const lower = paint.find(({ text }) => text === "ABC");
  const unchanged = paint.find(({ text }) => text.trim() === "ABC 123");
  const korean = paint.find(({ text }) => text.trim() === "한글");
  const control = paint.find(({ text }) => text === "한글 abc ABC 123");
  expect(lower?.font).toMatch(/16\.4\d*px/);
  expect(unchanged?.font).toBe(control?.font);
  expect(korean?.font).toBe(control?.font);
  expect(unchanged?.y).toBe(lower?.y);
  await captureTable(page, info, 2599);
});
