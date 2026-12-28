import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX rows follow their own alignment #2854", async ({ page: p }, info) => {
  const row = (jc: string, fill: string) =>
    `<w:tr><w:trPr><w:jc w:val="${jc}"/></w:trPr>${cell("row", `<w:shd w:fill="${fill}"/>`)}</w:tr>`;
  const canvas = await openDocx(
    p,
    table(row("center", "FF0000") + row("right", "0000FF"), "", [2000]),
  );
  await captureTable(p, info, 2854);
  // A 100pt table on a 487pt body from x=54: centred at 247.5, right at 441.
  const red = await countColors(canvas, { x: 260, y: 56, width: 70, height: 12 });
  const blue = await countColors(canvas, { x: 450, y: 72, width: 80, height: 12 });
  expect(red.red).toBeGreaterThan(200);
  expect(blue.blue).toBeGreaterThan(200);
  const margin = await countColors(canvas, { x: 56, y: 56, width: 90, height: 28 });
  expect([margin.red, margin.blue]).toEqual([0, 0]);
});
