import { expect, test } from "@playwright/test";
import { captureTable, cell, paragraph, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX floating tables that may not overlap are moved apart #2894 #3415", async ({
  page: p,
}, info) => {
  const floating = (x: number, fill: string) =>
    table(
      `<w:tr>${cell("box", `<w:shd w:fill="${fill}"/>`)}</w:tr>`.repeat(3),
      `<w:tblpPr w:vertAnchor="margin" w:horzAnchor="margin" w:tblpX="${x}" w:tblpY="200"/><w:tblOverlap w:val="never"/>`,
      [2000],
    ) + paragraph("after");
  const canvas = await openDocx(p, floating(0, "FF0000") + floating(600, "0000FF"));
  await captureTable(p, info, 2894);
  // Three 16pt rows each from y=64: the blue table stands beside the red one (#3415).
  const red = await countColors(canvas, { x: 54, y: 62, width: 100, height: 52 });
  expect(red.blue).toBe(0);
  const blue = await countColors(canvas, { x: 168, y: 62, width: 100, height: 52 });
  expect(blue.blue).toBeGreaterThan(2000);
});
