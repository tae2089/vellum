import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX columns follow the cell widths #2732", async ({ page: p }, info) => {
  const sized = (fill: string, twips: number) =>
    // Empty cells: text would cover some of the fill that is counted.
    cell("", `<w:tcW w:w="${twips}" w:type="dxa"/><w:shd w:fill="${fill}"/>`);
  const canvas = await openDocx(
    p,
    table(
      `<w:tr>${sized("FF0000", 1500)}${sized("00FF00", 4500)}${sized("0000FF", 3000)}</w:tr>`,
      "",
      [100, 100, 100],
    ),
  );
  await captureTable(p, info, 2732);
  const row = await countColors(canvas, { x: 0, y: 55, width: 595, height: 1 });
  const scale = await canvas.evaluate((c: HTMLCanvasElement) => c.width / 595);
  const points = [row.red, row.green, row.blue].map((count) => count / scale);
  for (const [i, expected] of [75, 225, 150].entries())
    expect(Math.abs(points[i] - expected)).toBeLessThan(3);
});
