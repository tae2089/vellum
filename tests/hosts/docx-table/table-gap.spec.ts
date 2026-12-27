import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX consecutive tables touch each other #2847", async ({ page: p }, info) => {
  const row = (fill: string) =>
    `<w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr>${cell("", `<w:shd w:fill="${fill}"/>`)}</w:tr>`;
  const canvas = await openDocx(
    p,
    table(row("0000FF"), "", [6000]) + table(row("00FF00"), "", [4000]),
  );
  await captureTable(p, info, 2847);
  // Rows of unpainted pixels between the blue fill above and the green fill below.
  const gap = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(Math.round(100 * scale), 0, 1, c.height).data;
    let blueEnd = -1;
    for (let y = 0; y < c.height; y++) {
      const [r, g, b] = [px[y * 4], px[y * 4 + 1], px[y * 4 + 2]];
      if (b > 200 && r < 80 && g < 80) blueEnd = y;
      if (g > 200 && r < 80 && b < 80) return (y - blueEnd - 1) / scale;
    }
    return -1;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  // The shared default border may cover a pixel or two of either fill.
  expect(gap).toBeLessThan(3);
});
