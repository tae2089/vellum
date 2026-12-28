import { expect, test } from "@playwright/test";
import { captureTable, cell, paragraph, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX floating tables align right and centre #2704", async ({ page: p }, info) => {
  const floating = (spec: string, fill: string) =>
    table(
      `<w:tr>${cell("box", `<w:shd w:fill="${fill}"/>`)}</w:tr>`,
      `<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpXSpec="${spec}" w:tblpY="1"/>`,
      [2000],
    ) + paragraph("text beside the table");
  const canvas = await openDocx(p, floating("right", "FF0000") + floating("center", "0000FF"));
  await captureTable(p, info, 2704);
  // A 100pt table: right starts at 441, centre at 247.5.
  const right = await countColors(canvas, { x: 450, y: 54, width: 80, height: 40 });
  const centre = await countColors(canvas, { x: 260, y: 54, width: 70, height: 80 });
  expect(right.red).toBeGreaterThan(200);
  expect(centre.blue).toBeGreaterThan(200);
});
