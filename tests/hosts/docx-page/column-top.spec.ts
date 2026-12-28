import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { wordPositions } from "./column-fixture";

test("#2902 DOCX balanced columns start at the same height", async ({ page: p }, info) => {
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
  const body = words
    .map((w) => `<w:p><w:pPr><w:spacing w:after="400"/></w:pPr><w:r><w:t>${w}</w:t></w:r></w:p>`)
    .join("");
  await openTable(p, `${body}<w:sectPr><w:cols w:num="3"/></w:sectPr>`);
  const [a, b, c, d, e] = await wordPositions(p, words);
  // Two words per column, each column starting level with the first.
  expect(b?.left).toBeCloseTo(a?.left ?? 0, 2);
  expect(c?.left).toBeGreaterThan(0.3);
  expect(c?.top).toBeCloseTo(a?.top ?? 0, 2);
  expect(d?.left).toBeCloseTo(c?.left ?? 0, 2);
  expect(e?.left).toBeGreaterThan(0.6);
  expect(e?.top).toBeCloseTo(a?.top ?? 0, 2);
  await captureTable(p, info, 2902);
});
