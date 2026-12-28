import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX floating tables align to the bottom and middle of the page #2704", async ({
  page: p,
}, info) => {
  const floating = (spec: string, fill: string) =>
    table(
      `<w:tr>${cell("box", `<w:shd w:fill="${fill}"/>`)}</w:tr>`,
      `<w:tblpPr w:vertAnchor="margin" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpYSpec="${spec}"/>`,
      [2000],
    ) + "<w:p/>";
  const canvas = await openDocx(p, floating("center", "FF0000") + floating("bottom", "0000FF"));
  await captureTable(p, info, 2704);
  // The body runs from 54pt to 788pt on the 842pt page; rows are 16pt.
  const middle = await countColors(canvas, { x: 260, y: 415, width: 70, height: 12 });
  const bottom = await countColors(canvas, { x: 260, y: 774, width: 70, height: 12 });
  expect(middle.red).toBeGreaterThan(200);
  expect(bottom.blue).toBeGreaterThan(200);
});
