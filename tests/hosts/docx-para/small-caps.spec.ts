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

test("DOCX ruby keeps the full size of uppercase letters and draws one annotation #3371", async ({
  page,
}) => {
  const ruby = (text: string, note: string, small: boolean) =>
    `<w:p><w:r><w:rPr><w:sz w:val="60"/>${small ? "<w:smallCaps/>" : ""}</w:rPr><w:ruby><w:rubyPr><w:hps w:val="26"/></w:rubyPr><w:rt><w:r><w:t>${note}</w:t></w:r></w:rt><w:rubyBase><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:rubyBase></w:ruby></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(page, ruby("abc DEF", "안내", true) + ruby("CONTROL", "비교", false));
  const paint = await readTextPaint(page);
  const lower = paint.find(({ text }) => text === "ABC");
  const upper = paint.find(({ text }) => text.trim() === "DEF");
  const control = paint.find(({ text }) => text === "CONTROL");
  expect(lower?.font).toContain("24.6px");
  expect(upper?.font).toBe(control?.font);
  expect(upper?.y).toBe(lower?.y);
  expect(upper?.x ?? 0).toBeGreaterThan((lower?.x ?? 0) + 10);
  const annotations = new Set(
    paint.filter(({ text }) => text === "안내").map(({ x, y }) => `${x}:${y}`),
  );
  expect(annotations.size).toBe(1);
});
