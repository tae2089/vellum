import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

test("DOCX cell text sits in the middle or at the bottom of a tall row #2554", async ({
  page: p,
}, info) => {
  const row = (align: string) =>
    `<w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr>${cell("MMMM", `<w:vAlign w:val="${align}"/><w:shd w:fill="FFFF00"/>`)}</w:tr>`;
  const canvas = await openDocx(p, table(row("top") + row("center") + row("bottom"), "", [3000]));
  await captureTable(p, info, 2554);
  const text = await inkLines(canvas);
  expect(text).toHaveLength(3);
  // Rows are 80pt tall from the 54pt top margin; lines are about 16pt.
  const offsets = text.map((line, row) => line.top - 54 - row * 80);
  expect(offsets[1] - offsets[0]).toBeGreaterThan(26);
  expect(offsets[1] - offsets[0]).toBeLessThan(38);
  expect(offsets[2] - offsets[0]).toBeGreaterThan(58);
  expect(offsets[2]).toBeLessThan(80);
});
