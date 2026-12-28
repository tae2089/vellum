import { expect, test } from "@playwright/test";
import { cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a noWrap column widens instead of covering its neighbour #3445", async ({ page: p }) => {
  const long = "MMMMMMMMMM MMMMM";
  // The second cell is filled; its fill starts where the widened first column ends.
  const row = `<w:tr>${cell(long, "<w:noWrap/>")}${cell("", '<w:shd w:fill="FF0000"/>')}</w:tr>`;
  const canvas = await openDocx(p, table(row, "", [1500, 3000]));
  const red = async (x: number) =>
    (await countColors(canvas, { x, y: 56, width: 8, height: 10 })).red;
  // The 75pt column would end at x=129.
  await expect.poll(() => red(230)).toBeGreaterThan(30);
  expect(await red(132)).toBe(0);
});
